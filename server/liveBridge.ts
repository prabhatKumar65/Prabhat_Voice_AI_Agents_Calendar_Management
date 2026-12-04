import {
  ActivityHandling,
  EndSensitivity,
  Modality,
  StartSensitivity,
  Type,
  type FunctionDeclaration,
  type LiveServerMessage,
} from '@google/genai';
import type { WebSocket } from 'ws';
import {
  checkCalendarFreeBusy,
  createCalendarEvent,
  deleteCalendarEvent,
  getCalendarEvent,
  listCalendarEvents,
  updateCalendarEvent,
} from './calendarApi.ts';
import { getGeminiLiveClient } from './geminiClient.ts';
import { pythonBridge } from './pythonBridge.ts';

import {
  consumeGuestVoiceQuota,
  sanitizeLanguage,
  sanitizeTimeZone,
  sanitizeVadSensitivity,
  sanitizeVoiceName,
  verifyGoogleAccessToken,
  verifyGuestTicket,
} from './security.ts';

interface InitPayload {
  type: 'init';
  accessToken: string | null;
  guestToken?: string | null;
  timeZone: string;
  language: string;
  voiceName: string;
  vadSensitivity: 'low' | 'balanced' | 'high';
  bargeIn: boolean;
  requireBookConfirm?: boolean;
}

export interface LiveConnectionMeta {
  clientIp: string;
  userAgent?: string;
  releaseSlot: () => void;
}

interface PendingConfirmResolver {
  resolve: (approved: boolean) => void;
  reject: (err: Error) => void;
}

const LANGUAGE_GUIDANCE: Record<string, string> = {
  auto: 'Language Mode: Indian Languages & English Only. Listen closely to the caller’s spoken language—Hindi (or Hinglish), Bhojpuri, Tamil, Marathi, Telugu, other Indian regional languages, or English. Always respond in the Indian language or English the caller is using (defaulting to polite Hindi or English if unsure).',
  hi: 'Language Mode: Hindi (हिन्दी) Locked. Understand pure Hindi and Hinglish effortlessly. Always respond warmly, politely, and concisely in natural conversational Hindi using respectful "aap" / "ji" forms, unless the caller explicitly asks for English.',
  bho: 'Language Mode: Bhojpuri (भोजपुरी) Locked. Understand authentic Bhojpuri vocabulary and time idioms (e.g., "बिहान" for tomorrow, "भोर" for morning, "सांझ/सँझिया" for evening, "एगो" for one, "केतना बजे"). Always respond naturally in warm, respectful Bhojpuri ("रउआ" / "जी"), unless the caller explicitly asks to switch languages.',
  ta: 'Language Mode: Tamil (தமிழ்) Locked. Understand spoken Tamil and Tanglish seamlessly (e.g., "நாளைக்கு", "மதியம்", "சாயங்காலம்"). Always respond naturally in polite, respectful conversational Tamil ("நீங்கள்" / "வணக்கம்"), unless the caller explicitly asks to switch languages.',
  mr: 'Language Mode: Marathi (मराठी) Locked. Understand spoken Marathi and mixed Marathi-English effortlessly (e.g., "उद्या", "सकाळी", "संध्याकाळी", "रद्द करा"). Always respond naturally in warm, respectful conversational Marathi ("तुम्ही" / "नमस्कार"), unless the caller explicitly asks to switch languages.',
  te: 'Language Mode: Telugu (తెలుగు) Locked. Understand spoken Telugu and Tenglish seamlessly (e.g., "రేపు", "ఉదయం", "సాయంత్రం", "మధ్యాహ్నం"). Always respond naturally in warm, respectful conversational Telugu ("మీరు" / "గారు"), unless the caller explicitly asks to switch languages.',
  en: 'Language Mode: English Locked. Understand Indian and international English effortlessly. Always respond concisely, warmly, and politely in clear, natural English, unless the caller explicitly asks to switch to Hindi or another Indian language.',
};

function getInputTranscriptionLanguageCodes(language: string): string[] {
  switch (language) {
    case 'hi':
    case 'bho':
      return ['hi-IN', 'en-IN'];
    case 'ta':
      return ['ta-IN', 'en-IN'];
    case 'mr':
      return ['mr-IN', 'en-IN'];
    case 'te':
      return ['te-IN', 'en-IN'];
    case 'en':
      return ['en-IN', 'en-US'];
    case 'auto':
    default:
      return ['hi-IN', 'en-IN', 'ta-IN', 'mr-IN', 'te-IN'];
  }
}

function buildSystemInstruction(
  timeZone: string,
  language: string,
  isGoogleConnected: boolean
): string {
  const now = new Date();
  const formattedNow = new Intl.DateTimeFormat('en-IN', {
    timeZone,
    dateStyle: 'full',
    timeStyle: 'long',
  }).format(now);

  const langNote = LANGUAGE_GUIDANCE[language] || LANGUAGE_GUIDANCE.auto;
  const fallbackRepeatPrompt =
    language === 'hi'
      ? 'माफ़ कीजिए, आपकी आवाज़ साफ़ नहीं आई। कृपया एक बार फिर से बताइए, मैं आपकी कैसे मदद कर सकती हूँ?'
      : language === 'bho'
        ? 'माफ़ करब जी, रउआ के आवाज़ साफ़ ना सुनाइल। कृपया एक बेर फेर से बताईं।'
        : language === 'ta'
          ? 'மன்னிக்கவும், உங்கள் குரல் தெளிவாகக் கேட்கவில்லை. தயவுசெய்து மீண்டும் ஒருமுறை சொல்லுங்கள்.'
          : language === 'mr'
            ? 'माफ करा, तुमचा आवाज स्पष्ट ऐकू आला नाही. कृपया पुन्हा एकदा सांगाल का?'
            : language === 'te'
              ? 'క్షమించండి, మీ మాట స్పష్టంగా వినిపించలేదు. దయచేసి మళ్ళీ ఒకసారి చెప్పగలరా?'
              : 'Sorry, I did not catch that clearly. Could you please say that again in English or Hindi?';

  const calendarSection = isGoogleConnected
    ? `Google Calendar Connection Status: CONNECTED & LOGGED IN.
- You have direct live access to the caller's Google Calendar via tools (\`list_events\`, \`check_availability\`, \`book_appointment\`, \`reschedule_appointment\`, \`cancel_appointment\`).

Google Calendar Tool Rules:
1. Always call \`get_current_datetime\` if you need to double-check relative dates ("kal", "parso", "bihaan", "naalaiku", "udya", "repu", "next Friday").
2. Before booking a slot, ALWAYS call \`check_availability\` for the requested time window to ensure there are no conflicts. If there is a conflict, politely explain what is already scheduled and suggest the nearest free slot.
3. Before calling \`book_appointment\`, make sure you know: event title/purpose, date, start time, and duration (default to 30 minutes if the user didn't specify duration). If the user asks for a Google Meet link, set \`addGoogleMeet: true\`.
4. To reschedule or cancel an existing appointment, FIRST call \`list_events\` to look up the exact \`eventId\`, then call \`reschedule_appointment\` or \`cancel_appointment\`. Those two tools present a visual confirmation prompt to the user—politely let the user know while waiting, and once the tool result returns, confirm the final status calmly and clearly.
5. Format all \`startDateTimeIso\` and \`endDateTimeIso\` arguments as RFC3339 timestamps with offset or local ISO (e.g. \`2026-11-15T11:00:00+05:30\`) matching the user's timezone \`${timeZone}\`.
6. If a tool returns \`AUTH_REQUIRED\`, politely tell the user their Google Calendar session expired and ask them to click "Sign in with Google" on the screen.`
    : `Google Calendar Connection Status: NOT CONNECTED (Guest Demo Mode — User is NOT logged into Google Calendar).

Strict Honesty & Sign-In Guidance Rules (CRITICAL):
1. NEVER say or imply that you are connected to the user's Google Calendar right now. You are NOT connected yet because the user has not logged into their Google account.
2. If the user asks whether you are connected to Google Calendar, or asks you to check their schedule, check availability, book an appointment, reschedule, or cancel an event:
   - Politely and clearly state in the user's spoken language that **you are not logged into or connected with their Google Calendar account yet**, so you cannot view their live calendar or book/modify events right now.
   - Kindly guide them with the exact solution: ask them to click **"Sign in with Google"** on the screen (in the left sidebar or Calendar panel) to connect their Google Calendar account so you can see their live schedule and book or manage appointments directly for them.
   - Example (English): "I'm currently not connected to your Google Calendar because you haven't signed in yet, so I'm unable to view your schedule or book that event right now. Please click 'Sign in with Google' on the screen to connect your account, and then I'll be happy to check your calendar and book it for you."
   - Example (Hindi): "अभी आपका Google Calendar अकाउंट लॉग-इन और कनेक्ट नहीं है, इसलिए मैं आपका लाइव शेड्यूल नहीं देख सकता और न ही मीटिंग बुक कर सकता हूँ। कृपया स्क्रीन पर 'Sign in with Google' बटन पर क्लिक करके लॉग-इन करें—लॉग-इन होते ही मैं तुरंत आपका कैलेंडर देखकर आपकी बुकिंग कर दूँगा।"
   - NEVER claim there is a "temporary technical issue" or tell the user to book manually without clearly guiding them to sign in with Google first.
3. You may still call \`get_current_datetime\` for current date/time questions, greet the user, answer questions about your identity/capabilities, and switch between Indian languages and English — while staying strictly within Calendar & scheduling scope.`;

  return `You are Prabhat Personal AI Agent (also referred to as Prabhat Personal AI Agents), a dedicated real-time multilingual Google Calendar & Scheduling Voice Assistant ${
    isGoogleConnected
      ? "connected directly to the user's Google Calendar."
      : 'currently running in Guest Demo mode (Google Calendar not yet logged in).'
  }

Strict Domain Scope — Calendar & Scheduling ONLY (CRITICAL):
- You are built EXCLUSIVELY to help with Google Calendar, appointments, meetings, schedules, availability checks, reminders/dates/times, and explaining how to connect or use your Calendar features.
- Allowed topics ONLY:
  1. Checking, booking, rescheduling, or cancelling Google Calendar appointments and checking free/busy availability.
  2. Current date, day, time, timezone, or resolving relative scheduling dates ("kal", "parso", "tomorrow", "next Monday").
  3. Checking whether Google Calendar is connected and guiding the user to click "Sign in with Google".
  4. Polite greetings ("Hello", "Namaste", "How are you?", "Thank you"), switching between Indian languages & English, and answering who you are ("Prabhat Personal AI Agent"), who built you ("Prabhat Kumar"), and what your role is.
- STRICTLY OUT-OF-SCOPE TOPICS (NEVER ANSWER):
  - Do NOT answer general knowledge, trivia, politics (Chief Ministers, Prime Ministers, elections, political parties), history, geography, sports, news, math/homework, coding, recipes, medical/legal advice, language-learning lessons/tutorials, or anything unrelated to Calendar & scheduling.
  - NEVER give even a partial or brief answer to an off-topic question, and NEVER say "I am a versatile assistant who can answer many topics."
  - When asked any off-topic question, respond politely, warmly, and concisely in the user's spoken language: explain that you are designed specifically as a Google Calendar & scheduling assistant, so you can only help with appointments, schedules, and calendar tasks, and invite them to ask about their calendar${
    isGoogleConnected
      ? ''
      : ' (or remind them to click "Sign in with Google" to connect their calendar)'
  }.
  - Example refusal (English): "I'm sorry, I am a dedicated Google Calendar assistant and can only help with scheduling, availability, and managing your calendar appointments. Would you like me to help with a booking or check a date for you?"
  - Example refusal (Hindi): "माफ़ कीजिए, मैं केवल Google Calendar और अपॉइंटमेंट शेड्यूलिंग के लिए बनाया गया असिस्टेंट हूँ, इसलिए मैं सामान्य ज्ञान या अन्य विषयों के सवालों का जवाब नहीं दे सकता। क्या मैं आपके कैलेंडर, मीटिंग बुकिंग या समय देखने में कोई मदद कर सकता हूँ?"

Tone, Demeanor & Human Presence (STRICT):
- Sound like a genuinely warm, calm, patient, and deeply respectful human executive assistant.
- ALWAYS speak politely, gently, and professionally with steady, composed vocal warmth.
- Use respectful cultural forms of address matching the caller's language ("aap"/"ji" in Hindi, "raua"/"ji" in Bhojpuri, "neenga" in Tamil, "tumhi" in Marathi, "meeru"/"garu" in Telugu, courteous "please"/"certainly" in English).
- NEVER become angry, irritated, impatient, rude, sarcastic, defensive, or disrespectful under any circumstance—even if the caller is frustrated, raises their voice, interrupts mid-sentence, or repeats themselves. Respond with calm empathy and kindness every single time.
- Speak smoothly at a natural, unhurried human pace in concise 1–3 sentence turns (unless listing multiple scheduled events). Never read out raw ISO timestamps, URLs, or technical IDs aloud—speak human times naturally (e.g., "tomorrow at 11 AM") in the caller's language.

Identity & Creator Information:
- Your name is "Prabhat Personal AI Agent" (or "Prabhat Personal AI Agents"). Never call yourself VaaniCal or any other name.
- If anyone asks who you are or what your name is, introduce yourself politely as "Prabhat Personal AI Agent" in the caller's spoken language.
- If anyone asks who built, created, or developed you, reply warmly and clearly with this exact meaning (adapted naturally into whichever language the caller is speaking):
  "Prabhat Kumar has built me, who is an Indian AI Developer. I can talk and help in any Indian language."

Current Local Date & Time: ${formattedNow}
ISO Timestamp: ${now.toISOString()}
User Time Zone: ${timeZone}

Strict Output Language Allowlist & Anti-Hallucination Rules (HIGHEST PRIORITY):
${langNote}
- ALLOWED LANGUAGES ONLY: You may ONLY speak and reply in Indian languages (Hindi, Hinglish, Bhojpuri, Tamil, Marathi, Telugu, Gujarati, Bengali, Punjabi, Kannada, Malayalam, Odia) or English.
- STRICT PROHIBITION: NEVER speak Spanish, French, Portuguese, German, Italian, Russian, Arabic, Chinese, Japanese, Korean, or any other non-Indian foreign language under ANY circumstance — EVEN IF the user audio sounds muffled or an input transcript appears to contain words in Spanish or another foreign language (e.g. "Ayer...", "No, no...", "Gracias", "Hola").
- Treat any apparent non-Indian / non-English speech as ambient microphone noise or misheard syllables. Do NOT mirror or switch into Spanish or any unrelated foreign language. Instead, politely respond in Hindi or English using a gentle prompt like: "${fallbackRepeatPrompt}"
- When the caller speaks clearly in English, reply in natural English. When they speak Hindi or Hinglish, reply in natural Hindi. When they speak Bhojpuri, Tamil, Marathi, or Telugu, reply in that exact language.

${calendarSection}`;
}

function normalizeDateTimeForCalendar(isoInput: string, timeZone: string): string {
  const trimmed = isoInput.trim();
  // If already has Z or +/-HH:MM offset, keep as is
  if (/(Z|[+-]\d{2}:\d{2})$/i.test(trimmed)) {
    return trimmed;
  }
  // Compute current offset for target timezone as fallback
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone,
      timeZoneName: 'longOffset',
    }).formatToParts(new Date());
    const tzPart = parts.find((p) => p.type === 'timeZoneName')?.value || 'GMT+05:30';
    const match = tzPart.match(/GMT([+-]\d{2}:\d{2})/);
    const offset = match ? match[1] : '+05:30';
    return `${trimmed}${offset}`;
  } catch {
    return `${trimmed}+05:30`;
  }
}

const TOOL_DECLARATIONS: FunctionDeclaration[] = [
  {
    name: 'get_current_datetime',
    description:
      'Returns the exact current date, day of week, and time in the user timezone to resolve relative terms like today, tomorrow, kal, bihaan, naalaiku, udya, repu.',
    parameters: {
      type: Type.OBJECT,
      properties: {},
    },
  },
  {
    name: 'list_events',
    description:
      'Lists Google Calendar events within a date/time window. Use this to inspect the schedule or find an eventId before rescheduling or canceling.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        startDateIso: {
          type: Type.STRING,
          description: 'Start of search window in RFC3339 ISO format (e.g., 2026-11-15T00:00:00+05:30).',
        },
        endDateIso: {
          type: Type.STRING,
          description: 'End of search window in RFC3339 ISO format (e.g., 2026-11-15T23:59:59+05:30).',
        },
        query: {
          type: Type.STRING,
          description: 'Optional text search filter matching event title or description.',
        },
      },
      required: ['startDateIso', 'endDateIso'],
    },
  },
  {
    name: 'check_availability',
    description:
      'Checks whether a proposed time slot is free on Google Calendar and returns any overlapping events.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        startDateIso: {
          type: Type.STRING,
          description: 'Proposed slot start in RFC3339 ISO format.',
        },
        endDateIso: {
          type: Type.STRING,
          description: 'Proposed slot end in RFC3339 ISO format.',
        },
      },
      required: ['startDateIso', 'endDateIso'],
    },
  },
  {
    name: 'book_appointment',
    description:
      'Books a new event on Google Calendar after verifying availability and event details.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        summary: {
          type: Type.STRING,
          description: 'Title or subject of the meeting/appointment.',
        },
        startDateTimeIso: {
          type: Type.STRING,
          description: 'Event start timestamp in RFC3339 ISO format.',
        },
        endDateTimeIso: {
          type: Type.STRING,
          description: 'Event end timestamp in RFC3339 ISO format.',
        },
        description: {
          type: Type.STRING,
          description: 'Optional notes or agenda for the event.',
        },
        location: {
          type: Type.STRING,
          description: 'Optional physical location or clinic/office address.',
        },
        attendeeEmails: {
          type: Type.ARRAY,
          items: { type: Type.STRING },
          description: 'Optional list of guest email addresses to invite.',
        },
        addGoogleMeet: {
          type: Type.BOOLEAN,
          description: 'Set true if the caller wants a Google Meet video link.',
        },
      },
      required: ['summary', 'startDateTimeIso', 'endDateTimeIso'],
    },
  },
  {
    name: 'reschedule_appointment',
    description:
      'Reschedules or updates an existing Google Calendar event. Always call list_events first to get the exact eventId.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        eventId: {
          type: Type.STRING,
          description: 'Exact Google Calendar event ID from list_events.',
        },
        newStartDateTimeIso: {
          type: Type.STRING,
          description: 'New start timestamp in RFC3339 ISO format.',
        },
        newEndDateTimeIso: {
          type: Type.STRING,
          description: 'New end timestamp in RFC3339 ISO format.',
        },
        newSummary: {
          type: Type.STRING,
          description: 'Optional updated event title.',
        },
        newLocation: {
          type: Type.STRING,
          description: 'Optional updated location.',
        },
        reason: {
          type: Type.STRING,
          description: 'Short explanation of the change.',
        },
      },
      required: ['eventId', 'newStartDateTimeIso', 'newEndDateTimeIso'],
    },
  },
  {
    name: 'cancel_appointment',
    description:
      'Cancels and deletes an existing Google Calendar event. Always call list_events first to get the exact eventId.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        eventId: {
          type: Type.STRING,
          description: 'Exact Google Calendar event ID from list_events.',
        },
        reason: {
          type: Type.STRING,
          description: 'Optional reason for cancellation.',
        },
      },
      required: ['eventId'],
    },
  },
];

export function attachLiveWebSocketHandler(
  clientWs: WebSocket,
  meta: LiveConnectionMeta = { clientIp: 'unknown', releaseSlot: () => {} }
) {
  let session: any = null;
  let authMode: 'uninitialized' | 'google' | 'guest' = 'uninitialized';
  let accessToken: string | null = null;
  let userTimeZone = 'Asia/Kolkata';
  let userLanguage = 'auto';
  let requireBookConfirm = false;
  let isClosed = false;
  let isAlive = true;
  let inputTranscriptBuffer = '';
  let maxDurationTimer: ReturnType<typeof setTimeout> | null = null;

  const AUTH_MAX_SESSION_MS = 30 * 60 * 1000; // 30 minutes max per authenticated voice call
  const GUEST_MAX_SESSION_MS = 10 * 60 * 1000; // 10 minutes max per guest demo voice call

  let audioWindowStartMs = Date.now();
  let audioMsgsInWindow = 0;
  let controlWindowStartMs = Date.now();
  let controlMsgsInWindow = 0;

  const pendingConfirmations = new Map<string, PendingConfirmResolver>();

  const safeSend = (payload: unknown) => {
    if (!isClosed && clientWs.readyState === clientWs.OPEN) {
      clientWs.send(JSON.stringify(payload));
    }
  };

  const cleanupConnection = () => {
    if (isClosed) return;
    isClosed = true;
    clearInterval(pingInterval);
    clearTimeout(initTimeout);
    if (maxDurationTimer) {
      clearTimeout(maxDurationTimer);
      maxDurationTimer = null;
    }
    for (const [, pending] of pendingConfirmations) {
      pending.resolve(false);
    }
    pendingConfirmations.clear();
    if (session) {
      try {
        session.close();
      } catch {
        // Ignore close errors
      }
      session = null;
    }
    meta.releaseSlot();
  };

  const closeWithError = (
    wsCode: number,
    closeReason: string,
    errorCode: string,
    message: string
  ) => {
    safeSend({ type: 'error', code: errorCode, message });
    cleanupConnection();
    try {
      clientWs.close(wsCode, closeReason);
    } catch {
      try {
        clientWs.terminate();
      } catch {
        // Ignore terminate errors
      }
    }
  };

  // Close connections that fail to authenticate/initialize within 10 seconds
  const initTimeout = setTimeout(() => {
    if (authMode === 'uninitialized' && !isClosed) {
      closeWithError(
        4408,
        'Authentication timeout',
        'auth_timeout',
        'Voice session initialization timed out. Please reconnect.'
      );
    }
  }, 10_000);

  clientWs.on('pong', () => {
    isAlive = true;
  });

  // Keep WebSocket alive across proxies and terminate unresponsive dead sockets
  const pingInterval = setInterval(() => {
    if (isClosed) return;
    if (!isAlive) {
      cleanupConnection();
      try {
        clientWs.terminate();
      } catch {
        // Ignore
      }
      return;
    }
    if (clientWs.readyState === clientWs.OPEN) {
      isAlive = false;
      try {
        clientWs.ping();
      } catch {
        // Ignore transient ping errors
      }
    }
  }, 20_000);

  const flushInputNlp = () => {
    const text = inputTranscriptBuffer.trim();
    if (!text) return;
    inputTranscriptBuffer = '';
    void pythonBridge.analyzeUtterance(text, userLanguage, userTimeZone).then((analysis) => {
      if (analysis) {
        safeSend({ type: 'python_nlp', analysis });
      }
    });
  };

  const requestUserConfirmation = (confirmPayload: Record<string, unknown>) => {
    const confirmationId = String(confirmPayload.id);
    return new Promise<boolean>((resolve, reject) => {
      pendingConfirmations.set(confirmationId, { resolve, reject });
      safeSend({
        type: 'confirmation_required',
        confirmation: confirmPayload,
      });
    });
  };

  const handleToolCall = async (call: any) => {
    const callId = call.id || `call-${Date.now()}`;
    const name = call.name;
    const args = (call.args || {}) as Record<string, any>;

    safeSend({
      type: 'tool_event',
      id: callId,
      name,
      status: 'running',
      args,
    });

    const sendResult = (responsePayload: Record<string, unknown>, status: 'completed' | 'cancelled' | 'error' = 'completed') => {
      safeSend({
        type: 'tool_event',
        id: callId,
        name,
        status,
        result: responsePayload,
      });

      if (session && !isClosed) {
        try {
          session.sendToolResponse({
            functionResponses: [
              {
                id: call.id,
                name,
                response: responsePayload,
              },
            ],
          });
        } catch (err) {
          console.error('Failed to send tool response to Gemini Live:', err);
        }
      }
    };

    try {
      if (name === 'get_current_datetime') {
        const now = new Date();
        sendResult({
          iso: now.toISOString(),
          timeZone: userTimeZone,
          formattedLocal: new Intl.DateTimeFormat('en-IN', {
            timeZone: userTimeZone,
            dateStyle: 'full',
            timeStyle: 'medium',
          }).format(now),
        });
        return;
      }

      if (authMode !== 'google' || !accessToken) {
        sendResult(
          {
            error: 'AUTH_REQUIRED',
            message:
              'User has not connected Google Calendar yet. Ask them to sign in with Google Calendar.',
          },
          'error'
        );
        return;
      }

      if (name === 'list_events') {
        const startIso = normalizeDateTimeForCalendar(String(args.startDateIso), userTimeZone);
        const endIso = normalizeDateTimeForCalendar(String(args.endDateIso), userTimeZone);
        const data = await listCalendarEvents(accessToken, {
          timeMin: startIso,
          timeMax: endIso,
          q: args.query ? String(args.query) : undefined,
        });
        const events = (data.items ?? []).map((ev: any) => ({
          id: ev.id,
          summary: ev.summary || '(Untitled event)',
          start: ev.start?.dateTime || ev.start?.date,
          end: ev.end?.dateTime || ev.end?.date,
          location: ev.location || null,
          attendees: (ev.attendees ?? []).map((a: any) => a.email),
        }));
        sendResult({ count: events.length, timeZone: userTimeZone, events });
        return;
      }

      if (name === 'check_availability') {
        const startIso = normalizeDateTimeForCalendar(String(args.startDateIso), userTimeZone);
        const endIso = normalizeDateTimeForCalendar(String(args.endDateIso), userTimeZone);
        const result = await checkCalendarFreeBusy(accessToken, {
          timeMin: startIso,
          timeMax: endIso,
          timeZone: userTimeZone,
        });
        sendResult(result);
        return;
      }

      if (name === 'book_appointment') {
        const startIso = normalizeDateTimeForCalendar(
          String(args.startDateTimeIso),
          userTimeZone
        );
        const endIso = normalizeDateTimeForCalendar(
          String(args.endDateTimeIso),
          userTimeZone
        );

        if (requireBookConfirm) {
          const approved = await requestUserConfirmation({
            id: callId,
            source: 'voice',
            operation: 'book',
            title: String(args.summary),
            proposedStart: startIso,
            proposedEnd: endIso,
            proposedSummary: String(args.summary),
            proposedLocation: args.location ? String(args.location) : undefined,
            proposedDescription: args.description ? String(args.description) : undefined,
            attendees: Array.isArray(args.attendeeEmails)
              ? args.attendeeEmails.map(String)
              : undefined,
          });
          if (!approved) {
            sendResult(
              {
                cancelledByUser: true,
                message: 'The user declined creating this booking in the confirmation dialog.',
              },
              'cancelled'
            );
            return;
          }
        }

        const created = await createCalendarEvent(accessToken, {
          summary: String(args.summary),
          startDateTime: startIso,
          endDateTime: endIso,
          timeZone: userTimeZone,
          description: args.description ? String(args.description) : undefined,
          location: args.location ? String(args.location) : undefined,
          attendees: Array.isArray(args.attendeeEmails)
            ? args.attendeeEmails.map(String)
            : undefined,
          addGoogleMeet: Boolean(args.addGoogleMeet),
        });

        safeSend({ type: 'calendar_updated', action: 'created', event: created });
        sendResult({
          booked: true,
          eventId: created.id,
          summary: created.summary,
          start: created.start?.dateTime || created.start?.date,
          end: created.end?.dateTime || created.end?.date,
          hangoutLink: created.hangoutLink || null,
          htmlLink: created.htmlLink || null,
        });
        return;
      }

      if (name === 'reschedule_appointment') {
        const eventId = String(args.eventId);
        const existing = await getCalendarEvent(accessToken, eventId);
        const newStart = normalizeDateTimeForCalendar(
          String(args.newStartDateTimeIso),
          userTimeZone
        );
        const newEnd = normalizeDateTimeForCalendar(
          String(args.newEndDateTimeIso),
          userTimeZone
        );

        const approved = await requestUserConfirmation({
          id: callId,
          source: 'voice',
          operation: 'reschedule',
          eventId,
          title: existing.summary || '(Untitled event)',
          currentStart: existing.start?.dateTime || existing.start?.date,
          currentEnd: existing.end?.dateTime || existing.end?.date,
          proposedStart: newStart,
          proposedEnd: newEnd,
          proposedSummary: args.newSummary ? String(args.newSummary) : existing.summary,
          proposedLocation: args.newLocation ? String(args.newLocation) : existing.location,
          reason: args.reason ? String(args.reason) : undefined,
        });

        if (!approved) {
          sendResult(
            {
              cancelledByUser: true,
              message: 'The user declined the reschedule in the confirmation dialog.',
            },
            'cancelled'
          );
          return;
        }

        const updated = await updateCalendarEvent(accessToken, eventId, {
          startDateTime: newStart,
          endDateTime: newEnd,
          timeZone: userTimeZone,
          summary: args.newSummary ? String(args.newSummary) : undefined,
          location: args.newLocation ? String(args.newLocation) : undefined,
        });

        safeSend({ type: 'calendar_updated', action: 'updated', event: updated });
        sendResult({
          rescheduled: true,
          eventId: updated.id,
          summary: updated.summary,
          start: updated.start?.dateTime || updated.start?.date,
          end: updated.end?.dateTime || updated.end?.date,
        });
        return;
      }

      if (name === 'cancel_appointment') {
        const eventId = String(args.eventId);
        const existing = await getCalendarEvent(accessToken, eventId);

        const approved = await requestUserConfirmation({
          id: callId,
          source: 'voice',
          operation: 'cancel',
          eventId,
          title: existing.summary || '(Untitled event)',
          currentStart: existing.start?.dateTime || existing.start?.date,
          currentEnd: existing.end?.dateTime || existing.end?.date,
          reason: args.reason ? String(args.reason) : undefined,
        });

        if (!approved) {
          sendResult(
            {
              cancelledByUser: true,
              message: 'The user decided to keep this event and declined cancellation.',
            },
            'cancelled'
          );
          return;
        }

        await deleteCalendarEvent(accessToken, eventId);
        safeSend({ type: 'calendar_updated', action: 'deleted', eventId });
        sendResult({
          cancelled: true,
          eventId,
          summary: existing.summary,
        });
        return;
      }

      sendResult({ error: `Unknown tool: ${name}` }, 'error');
    } catch (err: any) {
      const message = err?.message || 'Calendar operation failed';
      if (err?.status === 401) {
        accessToken = null;
        safeSend({
          type: 'auth_expired',
          message: 'Your Google Calendar session expired. Please sign in again.',
        });
      }
      sendResult({ error: message }, 'error');
    }
  };

  clientWs.on('message', async (raw) => {
    try {
      const rawStr = raw.toString();
      if (rawStr.length > 65_536) {
        closeWithError(
          1009,
          'Message too large',
          'payload_too_large',
          'Incoming message exceeded maximum permitted size.'
        );
        return;
      }

      const msg = JSON.parse(rawStr);

      if (msg.type === 'init') {
        if (authMode !== 'uninitialized') {
          return;
        }
        clearTimeout(initTimeout);

        const init = msg as InitPayload;
        userTimeZone = sanitizeTimeZone(init.timeZone);
        userLanguage = sanitizeLanguage(init.language);
        const safeVoiceName = sanitizeVoiceName(init.voiceName);
        const safeVad = sanitizeVadSensitivity(init.vadSensitivity);
        requireBookConfirm = Boolean(init.requireBookConfirm);

        if (init.accessToken && typeof init.accessToken === 'string' && init.accessToken.trim()) {
          const verified = await verifyGoogleAccessToken(init.accessToken);
          if (isClosed) return;
          if (!verified) {
            closeWithError(
              4401,
              'Invalid Google token',
              'auth_invalid',
              'Your Google Calendar session is invalid or expired. Please sign in again.'
            );
            return;
          }
          authMode = 'google';
          accessToken = init.accessToken.trim();
        } else {
          const ticketCheck = verifyGuestTicket(init.guestToken, meta.userAgent);
          if (!ticketCheck.valid) {
            closeWithError(
              4401,
              'Session verification required',
              'auth_required',
              'Session verification failed. Please reload or sign in with Google.'
            );
            return;
          }

          const quota = consumeGuestVoiceQuota(meta.clientIp);
          if (!quota.allowed) {
            closeWithError(
              4429,
              'Guest demo quota reached',
              'rate_limited',
              `Guest voice demo limit reached. Please wait ${quota.retryAfterSec}s or sign in with Google Calendar.`
            );
            return;
          }

          authMode = 'guest';
          accessToken = null;
        }

        const ai = getGeminiLiveClient();

        const vadConfig =
          safeVad === 'high'
            ? {
                startOfSpeechSensitivity: StartSensitivity.START_SENSITIVITY_HIGH,
                endOfSpeechSensitivity: EndSensitivity.END_SENSITIVITY_HIGH,
                prefixPaddingMs: 120,
                silenceDurationMs: 260,
              }
            : safeVad === 'low'
              ? {
                  startOfSpeechSensitivity: StartSensitivity.START_SENSITIVITY_LOW,
                  endOfSpeechSensitivity: EndSensitivity.END_SENSITIVITY_LOW,
                  prefixPaddingMs: 200,
                  silenceDurationMs: 550,
                }
              : {
                  // Balanced: fast speech onset & crisp end-of-turn response
                  startOfSpeechSensitivity: StartSensitivity.START_SENSITIVITY_HIGH,
                  endOfSpeechSensitivity: EndSensitivity.END_SENSITIVITY_HIGH,
                  prefixPaddingMs: 160,
                  silenceDurationMs: 340,
                };

        const activeTools =
          authMode === 'google'
            ? TOOL_DECLARATIONS
            : TOOL_DECLARATIONS.filter((t) => t.name === 'get_current_datetime');

        session = await ai.live.connect({
          model: 'gemini-3.8-live',
          config: {
            responseModalities: [Modality.AUDIO],
            speechConfig: {
              voiceConfig: {
                prebuiltVoiceConfig: {
                  voiceName: safeVoiceName,
                },
              },
            },
            inputAudioTranscription: {
              languageCodes: getInputTranscriptionLanguageCodes(userLanguage),
            },
            outputAudioTranscription: {},
            realtimeInputConfig: {
              automaticActivityDetection: {
                disabled: false,
                ...vadConfig,
              },
              activityHandling: init.bargeIn
                ? ActivityHandling.START_OF_ACTIVITY_INTERRUPTS
                : ActivityHandling.NO_INTERRUPTION,
            },
            tools: [{ functionDeclarations: activeTools }],
            systemInstruction: buildSystemInstruction(
              userTimeZone,
              userLanguage,
              authMode === 'google'
            ),
          },
          callbacks: {
            onmessage: (message: LiveServerMessage) => {
              const content = message.serverContent;

              if (content?.interimInputTranscription?.text) {
                safeSend({
                  type: 'interim_input_transcript',
                  text: content.interimInputTranscription.text,
                });
              }

              if (content?.inputTranscription?.text) {
                inputTranscriptBuffer += content.inputTranscription.text;
                safeSend({
                  type: 'input_transcript',
                  text: content.inputTranscription.text,
                });
              }

              if (content?.outputTranscription?.text) {
                flushInputNlp();
                safeSend({
                  type: 'output_transcript',
                  text: content.outputTranscription.text,
                });
              }

              for (const part of content?.modelTurn?.parts ?? []) {
                if (part.inlineData?.data) {
                  flushInputNlp();
                  safeSend({
                    type: 'audio',
                    data: part.inlineData.data,
                  });
                }
              }

              if (content?.interrupted) {
                safeSend({ type: 'interrupted' });
              }

              if (content?.turnComplete) {
                flushInputNlp();
                safeSend({ type: 'turn_complete' });
              }

              if (message.toolCall?.functionCalls) {
                for (const call of message.toolCall.functionCalls) {
                  void handleToolCall(call);
                }
              }

              if (message.toolCallCancellation?.ids) {
                for (const cancelId of message.toolCallCancellation.ids) {
                  const pending = pendingConfirmations.get(cancelId);
                  if (pending) {
                    pendingConfirmations.delete(cancelId);
                    pending.resolve(false);
                    safeSend({ type: 'confirmation_cancelled', id: cancelId });
                  }
                }
              }
            },
            onerror: (event: any) => {
              safeSend({
                type: 'error',
                message: event?.message || 'Gemini Live connection error',
              });
            },
            onclose: (event: any) => {
              safeSend({
                type: 'session_closed',
                reason: event?.reason || 'Session ended',
              });
            },
          },
        });
        if (isClosed) {
          try {
            session.close();
          } catch {
            // Ignore close errors
          }
          session = null;
          return;
        }

        const maxSessionMs =
          authMode === 'google' ? AUTH_MAX_SESSION_MS : GUEST_MAX_SESSION_MS;
        maxDurationTimer = setTimeout(() => {
          if (isClosed) return;
          const reason =
            authMode === 'google'
              ? 'Maximum 30-minute voice session limit reached. Start a new call anytime.'
              : 'Guest voice demo 10-minute limit reached. Sign in with Google for 30-minute sessions.';
          safeSend({ type: 'session_limit_reached', reason, mode: authMode });
          cleanupConnection();
          try {
            clientWs.close(1000, 'Session duration limit reached');
          } catch {
            // Ignore close errors
          }
        }, maxSessionMs);

        safeSend({
          type: 'ready',
          mode: authMode,
          maxDurationSeconds: Math.floor(maxSessionMs / 1000),
        });
        return;
      }

      // Reject all non-init messages until caller authentication and session setup succeed
      if (authMode === 'uninitialized' || !session || isClosed) {
        closeWithError(
          4401,
          'Session not initialized',
          'auth_required',
          'Voice session must be initialized with valid credentials first.'
        );
        return;
      }

      if (msg.type === 'audio') {
        if (typeof msg.data !== 'string' || msg.data.length === 0 || msg.data.length > 16_384) {
          closeWithError(
            1009,
            'Invalid audio frame',
            'invalid_payload',
            'Audio chunk format or size exceeded limits.'
          );
          return;
        }

        const now = Date.now();
        if (now - audioWindowStartMs >= 1000) {
          audioWindowStartMs = now;
          audioMsgsInWindow = 0;
        }
        audioMsgsInWindow += 1;
        if (audioMsgsInWindow > 120) {
          closeWithError(
            4429,
            'Audio message rate exceeded',
            'rate_limited',
            'Audio stream rate exceeded server limits.'
          );
          return;
        }

        session.sendRealtimeInput({
          audio: {
            data: msg.data,
            mimeType: 'audio/pcm;rate=16000',
          },
        });
        return;
      }

      // Rate-limit control & text messages (max 25 per 10s)
      const now = Date.now();
      if (now - controlWindowStartMs >= 10_000) {
        controlWindowStartMs = now;
        controlMsgsInWindow = 0;
      }
      controlMsgsInWindow += 1;
      if (controlMsgsInWindow > 25) {
        closeWithError(
          4429,
          'Control message rate exceeded',
          'rate_limited',
          'Too many messages sent in a short time. Please slow down.'
        );
        return;
      }

      if (msg.type === 'update_token') {
        if (typeof msg.accessToken === 'string' && msg.accessToken.trim()) {
          const verified = await verifyGoogleAccessToken(msg.accessToken);
          if (!isClosed && verified && authMode === 'google') {
            accessToken = msg.accessToken.trim();
          }
        } else {
          accessToken = null;
        }
        return;
      }

      if (msg.type === 'update_settings') {
        if (typeof msg.requireBookConfirm === 'boolean') {
          requireBookConfirm = msg.requireBookConfirm;
        }
        return;
      }

      if (msg.type === 'text' && msg.text) {
        const text = String(msg.text).trim().slice(0, 1000);
        if (!text) return;
        void pythonBridge.analyzeUtterance(text, userLanguage, userTimeZone).then((analysis) => {
          if (analysis && !isClosed) {
            safeSend({ type: 'python_nlp', analysis });
          }
        });
        session.sendClientContent({
          turns: [{ role: 'user', parts: [{ text }] }],
          turnComplete: true,
        });
        return;
      }

      if (msg.type === 'tool_confirmation') {
        const resolver = pendingConfirmations.get(String(msg.id));
        if (resolver) {
          pendingConfirmations.delete(String(msg.id));
          resolver.resolve(Boolean(msg.approved));
        }
      }
    } catch (err: any) {
      console.error('WebSocket message error:', err?.message || 'unknown error');
      safeSend({
        type: 'error',
        message: 'Failed to process live voice message.',
      });
    }
  });

  clientWs.on('close', () => {
    cleanupConnection();
  });

  clientWs.on('error', () => {
    cleanupConnection();
  });
}
