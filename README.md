# Prabhat Personal AI Agent

![React](https://img.shields.io/badge/React-19-61DAFB?logo=react&logoColor=black)
![TypeScript](https://img.shields.io/badge/TypeScript-Full--Stack-3178C6?logo=typescript&logoColor=white)
![Node.js](https://img.shields.io/badge/Node.js-Express%20%2B%20WS-339933?logo=node.js&logoColor=white)
![Python](https://img.shields.io/badge/Python-NLP%20Worker-3776AB?logo=python&logoColor=white)
![Gemini Live](https://img.shields.io/badge/Google-Gemini%20Live-4285F4?logo=google&logoColor=white)

A real-time multilingual voice AI assistant for **Google Calendar**, built by **Prabhat Kumar**. Speak naturally in **Hindi, Bhojpuri, Tamil, Marathi, Telugu, or English** to check availability, book meetings (with Google Meet), reschedule, or cancel events.

---

## Features

- **Multilingual Voice AI:** Real-time speech-to-speech powered by **Gemini Live** (`gemini-3.8-live`) with Indian language detection and barge-in support.
- **Google Calendar Automation:** List events, check free/busy slots, book meetings, and reschedule or cancel with confirmation prompts.
- **Python NLP & Slot Optimizer:** Isolated Python 3 worker for regional intent/entity parsing and smart free-slot ranking.
- **Dual Access Control:** Rate-limited **Guest Demo** (`10 min`/call) and **Google OAuth** (`30 min`/call) with instant Login/Logout and in-memory token security.
- **Hardened Gateway:** Origin allowlist, Google `tokeninfo` verification, HMAC guest tickets, rate limiting, and per-IP WebSocket limits.

---

## Tech Stack

| Layer | Technologies |
|---|---|
| **Frontend** | React 19, TypeScript, Vite 8, Tailwind CSS v4, Web Audio API (`AudioWorklet`) |
| **Backend** | Node.js, Express, `ws` WebSockets, TypeScript |
| **AI & Calendar** | `@google/genai` (`gemini-3.8-live`), Google Calendar API v3 |
| **Python Engine** | Python 3 IPC Worker, FastAPI (standalone option) |
| **Auth & Security** | Google Identity Services (OAuth 2.0), Firebase Auth, HMAC-SHA256 Tickets |

---

## System Architecture

```mermaid
flowchart LR
    User["Browser UI<br/>React 19 + AudioWorklet (16kHz/24kHz)"] <-->|"WSS /api/live & REST"| Gateway["Node.js + Express Gateway<br/>Auth · Rate Limits · Origin Check"]

    Gateway <-->|"Live Voice & Tools"| Gemini["Gemini Live API<br/>(gemini-3.8-live)"]
    Gateway <-->|"Stdin/Stdout JSON IPC"| Python["Python 3 Worker<br/>NLP & Slot Optimizer"]
    Gateway <-->|"Calendar v3 + TokenInfo"| Google["Google Calendar & OAuth2"]
```

### Voice & Tool Flow

```mermaid
sequenceDiagram
    participant U as User Mic/Speaker
    participant B as Browser AudioEngine
    participant S as Node WS Bridge
    participant G as Gemini Live + Calendar

    U->>B: Speaks (Hindi / Regional / English)
    B->>S: 16 kHz PCM Audio via WebSocket
    S->>G: Stream Audio + Auth Mode Tools
    G-->>S: 24 kHz Voice + Transcript + Tool Call
    S-->>B: Play Audio + Show Transcript / Confirm Modal
```

---

## Project Structure

```text
├── server.ts                 # Express server, rate limiters & WebSocket upgrade gate
├── server/
│   ├── liveBridge.ts         # Gemini Live session, VAD & calendar tool handler
│   ├── security.ts           # OAuth tokeninfo check, HMAC guest tickets & IP limits
│   ├── calendarApi.ts        # Google Calendar API v3 client
│   └── pythonBridge.ts       # Node <-> Python IPC bridge
├── python_backend/
│   ├── ipc_worker.py         # Child worker for Node.js IPC
│   ├── nlp_engine.py         # Indian language NLP & slot optimizer
│   └── fastapi_server.py     # Optional standalone FastAPI server
└── src/
    ├── App.tsx               # Main app & WebSocket/auth state
    ├── lib/                  # AudioEngine (AudioWorklet/VAD), Firebase/GIS auth, languages
    └── components/           # Voice stage, transcript console, Calendar & Python panels
```

---

## Quick Start

### 1. Install Dependencies

```bash
npm install
pip install -r python_backend/requirements.txt
```

### 2. Configure `.env`

```bash
cp .env.example .env
# Add GEMINI_API_KEY and optional ALLOWED_ORIGINS / SESSION_SECRET
```

### 3. Run Locally

```bash
# Development (http://localhost:3000)
npm run dev

# Production
npm run build
NODE_ENV=production npm start
```

---

**Author:** Prabhat Kumar — Indian AI Developer
---

**Author:** Prabhat Kumar — Indian AI Developer

### Copyright & Usage

Copyright © 2026 Prabhat Kumar. All rights reserved.

This project, including its original documentation, architecture, and implementation, is the intellectual work of Prabhat Kumar.

The public repository is intended for portfolio, educational viewing, and demonstration purposes only.

No permission is granted to reproduce, redistribute, modify, or commercially use the original project materials without prior written permission from the author.
## Application Preview

![Prabhat Personal AI Agent](screenshots/agents-ui.webp)
