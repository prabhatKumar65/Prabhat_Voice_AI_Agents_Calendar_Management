# Prabhat Personal AI Agent — Real-Time Multilingual Voice & Google Calendar Assistant

![React](https://img.shields.io/badge/React-19-61DAFB?logo=react&logoColor=black)
![TypeScript](https://img.shields.io/badge/TypeScript-Full--Stack-3178C6?logo=typescript&logoColor=white)
![Node.js](https://img.shields.io/badge/Node.js-Express%20%2B%20WebSocket-339933?logo=node.js&logoColor=white)
![Python](https://img.shields.io/badge/Python-NLP%20%26%20Slot%20Optimizer-3776AB?logo=python&logoColor=white)
![Gemini Live](https://img.shields.io/badge/Google-Gemini%20Live%20API-4285F4?logo=google&logoColor=white)
![Google Calendar](https://img.shields.io/badge/Google-Calendar%20API%20v3-4285F4?logo=googlecalendar&logoColor=white)

> **Prabhat Personal AI Agent** is a production-hardened, real-time multilingual voice AI assistant built by **Prabhat Kumar**. It enables natural, low-latency spoken conversations across Indian languages and English to inspect schedules, check availability, book appointments (with optional Google Meet links), reschedule meetings, and cancel events directly on **Google Calendar**.

---

## Table of Contents

- [Key Features](#-key-features)
- [Technology Stack](#-technology-stack)
- [System Architecture Diagrams](#-system-architecture-diagrams)
  - [1. High-Level Full-Stack & Security Architecture](#1-high-level-full-stack--security-architecture)
  - [2. Real-Time Voice, VAD & Barge-In Sequence](#2-real-time-voice-vad--barge-in-sequence)
  - [3. Dual Access & Calendar Confirmation Flow](#3-dual-access--calendar-confirmation-flow)
- [Audio & Voice Pipeline](#-audio--voice-pipeline)
- [AI Agent Tools & Domain Guard](#-ai-agent-tools--domain-guard)
- [Python NLP & Slot Optimization Engine](#-python-nlp--slot-optimization-engine)
- [Security & Access Control](#-security--access-control)
- [API Endpoints](#-api-endpoints)
- [Project Structure](#-project-structure)
- [Local Development Setup](#-local-development-setup)
- [Environment Variables](#-environment-variables)

---

## Key Features

- **Multilingual Indian & English Voice AI:** Supports **Auto-Detect**, **Hindi (हिन्दी)**, **Bhojpuri (भोजपुरी)**, **Tamil (தமிழ்)**, **Marathi (मराठी)**, **Telugu (తెలుగు)**, and **English** (including Hinglish/Tanglish/Tenglish code-switching). Speech-to-text detection is scoped to Indian languages and English (`hi-IN`, `en-IN`, `ta-IN`, `mr-IN`, `te-IN`) to prevent false foreign-language hallucinations.
- **Dedicated Calendar-Only Scope:** Strictly engineered for Google Calendar scheduling, availability checks, date/time queries, and Calendar sign-in guidance—politely declining unrelated off-topic questions.
- **Full Google Calendar Automation:**
  - View upcoming events (`Today`, `Tomorrow`, `Next 7 Days`) with live keyword search.
  - Check real-time free/busy conflicts before booking.
  - Book appointments with optional attendees, location, description, and **Google Meet** conferencing links.
  - Reschedule or cancel events via voice or UI with **explicit modal confirmation** before mutating calendar data.
- **Low-Latency Bidirectional Audio + Barge-In:** Custom browser `AudioWorklet` captures `16 kHz` mono PCM audio and plays `24 kHz` Gemini Live audio with jitter buffering, adaptive RMS Voice Activity Detection (VAD), high-pass filtering, optional noise-gate with silence tail, and instant **barge-in interruption**.
- **Hybrid Node.js + Python Runtime:** Node.js/Express orchestrates WebSockets, OAuth token validation, Gemini Live streaming, and Google Calendar API calls, while an isolated Python 3 IPC worker (`python_backend/ipc_worker.py`) performs regional NLP intent classification, temporal entity extraction, and workday slot optimization (plus a standalone FastAPI server option).
- **Dual Access Modes + Always-Available Login/Logout:**
  - **Guest Demo Mode:** Rate-limited (`10 min` max per call, `10 calls/hr/IP`) using HMAC-SHA256 signed guest session tickets with general voice & datetime tools enabled, while honestly guiding unauthenticated callers to sign in with Google for live Calendar actions.
  - **Google Authenticated Mode:** Verified via Google `tokeninfo` (`30 min` max per call) with full Google Calendar tool access, seamless guest-to-Google session upgrade on sign-in, and one-click **Logout** (revoking in-memory OAuth tokens and resetting state) in the header, sidebar, and Calendar panel.
- **Enterprise Agent Desk UI:** Custom PNG avatar portrait uploader, live vocal cadence equalizer, real-time dB waveform visualizer, live transcripts with Python NLP telemetry tags, and configurable VAD sensitivity (`low` / `balanced` / `high`) and Gemini voice personas (`Zephyr`, `Kore`, `Puck`, `Charon`, `Fenrir`).

---

## Technology Stack

| Layer | Technologies |
|---|---|
| **Frontend** | React 19, TypeScript, Vite 8, Tailwind CSS v4, Lucide React, Motion |
| **Audio & Speech UI** | Web Audio API (`AudioContext` 16 kHz / 24 kHz), `AudioWorklet`, Canvas/AnalyserNode Waveforms, Custom RMS VAD |
| **Backend Gateway** | Node.js, Express 4, `ws` WebSocket Server, TypeScript (`tsx` in dev / Node native TS in prod) |
| **AI & Voice Engine** | Google Gemini Live API (`@google/genai` SDK, `gemini-3.8-live`) with Server-Side Function Calling |
| **Python NLP Worker** | Python 3, Stdout/Stdin JSON-Lines IPC Worker, FastAPI & Uvicorn (standalone mode), `zoneinfo` |
| **Authentication** | Google Identity Services (GIS OAuth 2.0), Firebase Authentication (`signInWithPopup` / `signInWithRedirect` fallback) |
| **Calendar Integration** | Google Calendar API v3 (`events`, `freeBusy`, `calendarList`, Google Meet `conferenceData`) |
| **Security Controls** | HMAC-SHA256 Guest Tickets, Google `tokeninfo` Verification, Sliding-Window Rate Limiters, Origin Allowlist, IP Concurrency Caps |

---

## System Architecture Diagrams

### 1. High-Level Full-Stack & Security Architecture

```mermaid
flowchart TB
    subgraph Client["Browser Client (React 19 + Vite + Web Audio API)"]
        UI["Enterprise Portal UI<br/>(SpeakingAgentStage, VoiceAgentConsole,<br/>CalendarPanel, PythonPipelinePanel, Settings)"]
        Audio["VoiceAudioEngine<br/>AudioWorklet 16kHz PCM In / 24kHz PCM Out<br/>Adaptive VAD + Barge-In"]
        AuthClient["Google Auth Client<br/>GIS OAuth + Firebase Auth<br/>(In-Memory Access Token Only)"]
        GuestClient["Guest Ticket Cache<br/>(In-Memory HMAC Ticket)"]
    end

    subgraph Server["Node.js + Express Security & Orchestration Gateway (server.ts)"]
        Headers["Security Headers + Trust Proxy (1)<br/>+ 100KB JSON Limit"]
        RateLimit["Sliding-Window Rate Limiters<br/>& WebSocket Origin Allowlist<br/>& IP Concurrency Cap (2/IP, 50 Global)"]
        AuthGate["Auth Verifier (server/security.ts)<br/>1. Google tokeninfo + Scope/Audience Check<br/>2. HMAC-SHA256 Guest Ticket Check"]
        LiveBridge["Gemini Live WS Bridge<br/>(server/liveBridge.ts)<br/>10m Guest / 30m Google Caps<br/>80–120 audio/s & 25/10s ctrl limits"]
        CalProxy["Google Calendar Proxy<br/>(server/calendarApi.ts)"]
        PyBridge["Python IPC Bridge<br/>(server/pythonBridge.ts)"]
    end

    subgraph External["AI, Python & Google Cloud Services"]
        Gemini["Google Gemini Live API<br/>(gemini-3.8-live)<br/>Audio + Transcription + Tool Calls"]
        Python["Python 3 IPC Worker<br/>(python_backend/ipc_worker.py)<br/>Multilingual NLP & Slot Optimizer"]
        GCal["Google Calendar API v3<br/>& OAuth2 TokenInfo"]
    end

    UI --> Audio
    UI --> AuthClient
    UI --> GuestClient

    Audio <-->|"WSS /api/live (512KB maxPayload)"| RateLimit
    AuthClient -->|"HTTPS + Bearer Token"| Headers
    GuestClient -->|"POST /api/session/guest"| Headers

    Headers --> RateLimit --> AuthGate
    AuthGate --> LiveBridge
    AuthGate --> CalProxy
    AuthGate --> PyBridge

    LiveBridge <-->|"Server-Side API Key<br/>Realtime PCM + Tool Calls"| Gemini
    LiveBridge -->|"Tool Execution"| CalProxy
    LiveBridge -->|"Utterance NLP Analysis"| PyBridge
    PyBridge <-->|"Stdin/Stdout JSON-RPC"| Python
    CalProxy <-->|"REST + User Bearer Token"| GCal
    AuthGate -.->|"Verify Token & Scopes"| GCal
```

---

### 2. Real-Time Voice, VAD & Barge-In Sequence

```mermaid
sequenceDiagram
    autonumber
    actor User as Caller (Mic & Speakers)
    participant Audio as VoiceAudioEngine (Browser)
    participant WS as Node WS Bridge (/api/live)
    participant Py as Python NLP Worker
    participant Gemini as Gemini Live API (gemini-3.8-live)

    User->>Audio: Clicks "Talk to Prabhat Personal AI Agent"
    Audio->>Audio: Request Mic (EchoCancel, NoiseSuppress, AGC)<br/>Start 16kHz Input & 24kHz Output AudioContexts
    Audio->>WS: WebSocket Connect (Origin + IP Slot Check)
    WS-->>Audio: Open
    Audio->>WS: { type: "init", accessToken | guestToken, language, voiceName, vadSensitivity }
    WS->>WS: Verify Google TokenInfo OR HMAC Guest Ticket<br/>Consume Guest Quota if unauthenticated
    WS->>Gemini: ai.live.connect(systemInstruction, tools, VAD, languageCodes)
    WS-->>Audio: { type: "ready", mode, maxDurationSeconds }

    loop Continuous Low-Latency Voice Streaming
        User->>Audio: Speaks in Hindi / Bhojpuri / Tamil / Marathi / Telugu / English
        Audio->>Audio: 60Hz High-Pass Filter + RMS VAD + 512-sample PCM16 (32ms)
        Audio->>WS: { type: "audio", data: base64Pcm16k }
        WS->>Gemini: sendRealtimeInput(audio/pcm;rate=16000)
    end

    Gemini-->>WS: inputTranscription + outputTranscription + 24kHz Audio Chunks
    WS->>Py: analyzeUtterance(transcript, language, timeZone)
    Py-->>WS: { intent, confidence, entities, latencyMs }
    WS-->>Audio: { type: "python_nlp", analysis } + { type: "audio", data }
    Audio->>User: Jitter-buffered 24kHz Audio Playback

    opt User Speaks Mid-Response (Barge-In Enabled)
        User->>Audio: Interrupts Agent Speech
        Audio->>Audio: Detect Barge-In RMS -> stopOutputPlayback()
        Gemini-->>WS: { interrupted: true }
        WS-->>Audio: { type: "interrupted" }
    end
```

---

### 3. Dual Access & Calendar Confirmation Flow

```mermaid
flowchart LR
    Start([Caller Connects to /api/live]) --> HasToken{Valid Google<br/>OAuth Token?}

    HasToken -- "No (Guest Demo)" --> GuestCheck["Verify HMAC Guest Ticket<br/>+ 10 calls/hr/IP Quota"]
    GuestCheck --> GuestSession["Guest Mode Session (10-min cap)<br/>Only get_current_datetime enabled<br/>Politely guides user to 'Sign in with Google'"]

    HasToken -- "Yes (Verified via Google tokeninfo)" --> AuthSession["Authenticated Session (30-min cap)<br/>All 6 Calendar Tools Enabled"]

    AuthSession --> ToolCall{Gemini Calls Tool}
    ToolCall -- "list_events / check_availability" --> CalRead["Fetch Calendar API v3"]
    ToolCall -- "book_appointment" --> BookConfirm{Require Book<br/>Confirm?}
    BookConfirm -- "No" --> CalWrite["Create Event + Optional Meet Link"]
    BookConfirm -- "Yes" --> Modal["ConfirmationModal<br/>(User Approve / Decline)"]

    ToolCall -- "reschedule_appointment /<br/>cancel_appointment" --> FetchExisting["Fetch Current Event Details"] --> Modal
    Modal -- "Approved" --> CalMutate["PATCH / DELETE Google Calendar"] --> RefreshUI["Emit calendar_updated -> Sync UI"]
    Modal -- "Declined" --> CancelResp["Return cancelledByUser to Gemini"]
```

---

## Audio & Voice Pipeline

| Stage | Configuration | Purpose |
|---|---|---|
| **Microphone Capture** | `16 kHz`, mono, `echoCancellation: true`, `noiseSuppression: true`, `autoGainControl: true` | Clean vocal capture across laptop and mobile mics |
| **Pre-Processing** | `~60 Hz` high-pass filter + `512`-sample (`32 ms`) `AudioWorklet` frames | Removes DC rumble while keeping voice onset latency minimal |
| **Client VAD** | Adaptive noise floor + configurable RMS thresholds (`high` / `balanced` / `low`) | Real-time speaking state, waveform energy, and instant barge-in |
| **Optional Noise Gate** | `320 ms` pre-roll queue + `700 ms` clean digital silence tail | Prevents room noise transmission while ensuring server VAD endpoints cleanly |
| **Server VAD** | Gemini Live `automaticActivityDetection` (`260 ms`–`550 ms` silence window) | Crisp, natural turn-taking across Indian accents and mixed dialects |
| **Audio Playback** | `24 kHz` `AudioContext` (`latencyHint: 'interactive'`), `35 ms` jitter buffer + `1.5 ms` fade-in | Click-free, gapless spoken output |

---

## AI Agent Tools & Domain Guard

Gemini Live (`gemini-3.8-live`) is wired with six server-side function declarations in `server/liveBridge.ts`:

| Tool Name | Access Level | Function |
|---|---|---|
| `get_current_datetime` | Guest & Authenticated | Resolves current local date, day, and time for relative words (`kal`, `bihaan`, `naalaiku`, `udya`, `repu`) |
| `list_events` | Authenticated Only | Queries Google Calendar events within a time range or search query |
| `check_availability` | Authenticated Only | Checks Google Calendar `freeBusy` windows to prevent double-booking |
| `book_appointment` | Authenticated Only | Creates a Google Calendar event (supports attendees, location, notes, and Google Meet link) |
| `reschedule_appointment` | Authenticated Only | Looks up existing event and triggers mandatory UI **ConfirmationModal** before updating |
| `cancel_appointment` | Authenticated Only | Looks up existing event and triggers mandatory UI **ConfirmationModal** before deleting |

**Strict Domain Scope:** The system prompt enforces a dedicated Google Calendar & scheduling boundary—politely refusing off-topic general trivia, politics, history, or tutorials and redirecting callers back to calendar tasks or Google sign-in.

---

## Python NLP & Slot Optimization Engine

The Python backend runs automatically as a persistent child process managed by `server/pythonBridge.ts` (and can also run standalone via FastAPI):

- **Regional Intent & Entity Extraction (`python_backend/nlp_engine.py`):**
  - Detects script & language (`Devanagari`, `Tamil`, `Telugu`, `Latin`, Hindi, Bhojpuri, Tamil, Marathi, Telugu, English/Hinglish).
  - Classifies scheduling intents (`book_appointment`, `reschedule_appointment`, `cancel_appointment`, `check_availability`, `list_events`, `identity_query`, `general_scheduling`).
  - Extracts relative dates, Indian time-of-day idioms (`भोर`, `सुबह`, `सांझ`, `बिहान`, `நாளை`, `उद्या`, `రేపు`), durations, and Google Meet cues.
- **Ergonomic Slot Optimizer:** Evaluates workday availability windows against live Google Calendar busy blocks and ranks conflict-free intervals.
- **Privacy Isolation:** `/api/python/status` strips host PIDs and cross-user utterance telemetry so each caller sees only their own session metrics.

---

## Security & Access Control

- **Server-Side Gemini API Key:** `GEMINI_API_KEY` stays strictly on the server (`server/geminiClient.ts`) and is never bundled or sent to the browser.
- **In-Memory OAuth Token Isolation:** Google Calendar access tokens live strictly in memory (`src/lib/firebaseAuth.ts`)—never stored in `localStorage`, `sessionStorage`, or cookies. **Logout** revokes the active OAuth token and clears session/UI state.
- **Server-Side Token Verification (`server/security.ts`):** Every authenticated WebSocket `init` and Python API request verifies the Google OAuth token via `https://oauth2.googleapis.com/tokeninfo` (checking expiry, Calendar scopes, and OAuth client audience).
- **HMAC-SHA256 Signed Guest Tickets:** Unauthenticated callers receive a short-lived (`1 hr`) HMAC-SHA256 ticket bound to a normalized `User-Agent` hash for demo voice access, with automatic stale-ticket refresh on server restart.
- **Abuse & DoS Protections:**
  - WebSocket `Origin` validation against `ALLOWED_ORIGINS` / `APP_URL` / same-host checks.
  - Per-IP WebSocket concurrency limits (`2` concurrent connections per IP, `50` global) and `512 KB` max frame payload.
  - Voice session duration caps (`10 min` guest, `30 min` authenticated) and guest voice quota (`10` calls/hour/IP).
  - Message throttling (`120` audio frames/sec, `25` control msgs / `10 sec`) and `10 sec` uninitialized handshake timeout.
  - Sliding-window REST rate limiting on `/api/session/guest`, `/api/python/*`, and `/api/calendar/*`.
  - Security headers (`X-Content-Type-Options: nosniff`, `Referrer-Policy`, `Permissions-Policy`, `Cross-Origin-Opener-Policy`, production `HSTS`).

---

## API Endpoints

| Protocol / Method | Path | Auth | Purpose |
|---|---|---|---|
| `GET` | `/api/health` | Public | Health check (`{ ok: true }`) |
| `POST` | `/api/session/guest` | Rate-limited | Issues HMAC-SHA256 signed guest session ticket |
| `WS` | `/api/live` | Google Bearer OR Guest Ticket | Bidirectional Gemini Live audio, transcript, NLP, & Calendar tool bridge |
| `GET` | `/api/python/status` | Google Bearer OR Guest Ticket | Python worker readiness & runtime version |
| `POST` | `/api/python/analyze` | Google Bearer OR Guest Ticket | Multilingual Indian NLP intent & entity analysis |
| `POST` | `/api/python/suggest-slots` | Google Bearer OR Guest Ticket | Conflict-free workday slot optimization (live free/busy when signed in) |
| `GET` | `/api/calendar/profile` | Google Bearer | Primary calendar ID, summary, and timezone |
| `GET` | `/api/calendar/events` | Google Bearer | List events in a time window |
| `POST` | `/api/calendar/events` | Google Bearer | Create a new Google Calendar event (with optional Google Meet) |
| `PATCH` | `/api/calendar/events/:eventId` | Google Bearer | Reschedule / update an existing event |
| `DELETE` | `/api/calendar/events/:eventId` | Google Bearer | Cancel / delete an existing event |

---

## Project Structure

```text
.
├── server.ts                         # Express HTTP + WebSocket upgrade gateway & rate limiters
├── server/
│   ├── calendarApi.ts                # Google Calendar API v3 integration (events, freeBusy, Meet)
│   ├── geminiClient.ts               # Server-side @google/genai client setup
│   ├── liveBridge.ts                 # Gemini Live WS bridge, VAD config, domain guard, tool runner
│   ├── pythonBridge.ts               # Node <-> Python stdin/stdout JSON-lines IPC manager
│   └── security.ts                   # HMAC guest tickets, tokeninfo verifier, rate limits, Origin check
├── python_backend/
│   ├── ipc_worker.py                 # Persistent JSON-lines IPC worker spawned by Node.js
│   ├── nlp_engine.py                 # Multilingual Indian intent/entity parser & slot optimizer
│   ├── fastapi_server.py             # Optional standalone FastAPI + Uvicorn server
│   └── requirements.txt              # Python dependencies
├── src/
│   ├── App.tsx                       # Root portal state, WebSocket lifecycle, auth & modals
│   ├── lib/
│   │   ├── audioEngine.ts            # 16kHz/24kHz Web Audio API, AudioWorklet, VAD & barge-in
│   │   ├── firebaseAuth.ts           # Google Identity Services (GIS) + Firebase Auth & token revoke
│   │   ├── guestSession.ts           # In-memory guest ticket client & auto-refresh helper
│   │   └── languages.ts              # Regional language profiles & voice persona definitions
│   └── components/
│       ├── SpeakingAgentStage.tsx    # Animated voice stage, equalizer bars, session timer & controls
│       ├── VoiceAgentConsole.tsx     # Real-time dB waveform, live transcript & text composer
│       ├── CalendarPanel.tsx         # Live Google Calendar agenda, filters, sync & Logout
│       ├── PythonPipelinePanel.tsx   # Interactive Python NLP sandbox & slot optimizer UI
│       ├── AgentSettingsPanel.tsx    # Custom PNG avatar, voice persona, VAD & confirmation settings
│       ├── Sidebar.tsx               # Navigation, Google Login/Logout & language selector
│       ├── BookingModal.tsx          # Manual event creation / reschedule modal
│       ├── ConfirmationModal.tsx     # Explicit approval modal for reschedule/cancel/booking
│       ├── WaveformVisualizer.tsx    # Live audio input/output frequency & RMS meter
│       ├── AgentAvatar.tsx           # Speaking/listening avatar badge
│       └── GoogleSignInButton.tsx    # Google OAuth sign-in button
├── firebase-applet-config.json       # Firebase & Google OAuth public client configuration
├── .env.example                      # Safe environment variable template
├── package.json                      # Node dependencies & scripts
└── vite.config.ts                    # Vite + React + Tailwind v4 configuration
```

---

## Local Development Setup

### Prerequisites
- **Node.js** `>= 22`
- **Python** `>= 3.10`
- **Gemini API Key** from [Google AI Studio](https://aistudio.google.com/apikey)
- **Google OAuth Client / Firebase Config** (`firebase-applet-config.json`) with `http://localhost:3000` authorized for Google Calendar scopes (`calendar.events`, `calendar.readonly`)

### 1. Install Dependencies

```bash
# Install Node.js & React dependencies
npm install

# Install Python dependencies
pip install -r python_backend/requirements.txt
```

### 2. Configure Environment

```bash
cp .env.example .env
```

Fill in `GEMINI_API_KEY` (and `SESSION_SECRET` for production) inside `.env`.

### 3. Run in Development Mode

```bash
# Starts Express + Vite HMR/middleware + WebSocket /api/live + Python IPC worker on port 3000
npm run dev
```

Open **`http://localhost:3000`** in your browser.

### 4. Production Build & Start

```bash
npm run build
NODE_ENV=production npm start
```

### Optional: Standalone Python FastAPI Mode

```bash
uvicorn python_backend.fastapi_server:app --host 0.0.0.0 --port 8000 --reload
```

---

## Environment Variables

| Variable | Required | Description |
|---|---|---|
| `GEMINI_API_KEY` | Yes | Server-side Google Gemini API key (never exposed to browser) |
| `PORT` | No | HTTP & WebSocket server port (default: `3000`) |
| `NODE_ENV` | No | `development` or `production` |
| `APP_URL` | No | Public application URL (e.g., `http://localhost:3000`) |
| `ALLOWED_ORIGINS` | Recommended (Prod) | Comma-separated origin allowlist for WebSocket upgrades |
| `SESSION_SECRET` | Recommended (Prod) | Secret used to sign HMAC-SHA256 guest demo session tickets |

---

## Author

**Prabhat Kumar** — Indian AI Developer  
Focus Areas: Multilingual Voice AI · Generative AI · Agentic Function Calling · Real-Time WebSockets · Google Calendar Automation
