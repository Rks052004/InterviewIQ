# InterviewIQ

An AI-driven mock interview platform. A candidate uploads a resume, is monitored through their webcam (face and object detection), and holds a real-time voice conversation with an AI interviewer. At the end, the platform produces a scoring report from the saved interview transcript.

## Features

- **Resume-based interview**: the interviewer reads the uploaded resume (with OCR for scanned PDFs) and asks about the candidate's own projects and experience.
- **Live voice conversation**: speech-to-text and text-to-speech through Azure Cognitive Services, with the interviewer's replies streamed as they are generated.
- **Two rounds**: a technical and project round, then an HR round. Round length is configurable.
- **Coding test**: candidates solve coding questions, which are run on Wandbox.
- **Proctoring**: webcam face and object detection in the browser (face-api.js, TensorFlow.js).
- **Feedback report**: a scored report generated from the interview transcript.
- **Bring your own key**: candidates can use their own Groq API key instead of the shared server key.

## Tech stack

- **Client**: React 18, Vite, Firebase (auth and Firestore), socket.io-client, Monaco editor, Three.js.
- **Server**: Node.js, Express, socket.io, MongoDB with Mongoose.
- **AI and speech**: Groq (LLM and Whisper), Azure Cognitive Services (speech-to-text and text-to-speech).

## Project structure

```
client/   React + Vite frontend
server/   Express + socket.io backend
```

The two packages are developed and run independently. There is no root-level `package.json`.

## Prerequisites

- Node.js 20.19 or newer (needed for the database tests)
- A MongoDB database (a local instance or MongoDB Atlas)
- A Firebase project with Authentication and Firestore enabled
- A Groq API key
- An Azure Speech resource (key and region)

## Setup

### 1. Server

```bash
cd server
npm install
cp .env.example .env
```

Fill in `server/.env`. The required variables are:

| Variable | Purpose |
| --- | --- |
| `MONGODB_URI` | MongoDB connection string |
| `AZURE_SPEECH_KEY` | Azure Speech key |
| `AZURE_SPEECH_REGION` | Azure Speech region |

Optional variables include `GROQ_API_KEY` and `ALLOW_SHARED_GROQ_KEY`, `PUBLIC_BASE_URL`, `ROUND_TARGET_SEC`, `STREAMING_STT`, `STREAMING_TTS`, `AZURE_STT_LANGUAGE`, and `CLEANUP_RETENTION_DAYS`. See `server/.env.example` for descriptions.

Start the server (port 3000):

```bash
npm start
```

### 2. Client

```bash
cd client
npm install
cp .env.example .env
```

Fill in the `VITE_FIREBASE_*` values from your Firebase project settings. Set `VITE_SERVER_URL` if the server is not at `http://localhost:3000`.

Start the development server:

```bash
npm run dev
```

## Scripts

Client (`client/`):

| Command | Description |
| --- | --- |
| `npm run dev` | Start the Vite development server |
| `npm run build` | Create a production build |
| `npm run preview` | Preview the production build |
| `npm run lint` | Run ESLint |

Server (`server/`):

| Command | Description |
| --- | --- |
| `npm start` | Start the server |
| `npm run test:db` | Database tests, using an in-memory MongoDB |
| `npm run test:resume` | Resume reading and OCR tests |
| `npm run test:conversation` | Interviewer conversation behaviour tests |
| `npm run test:cleanup` | Startup cleanup tests |
| `npm run check:speech` | Checks Azure Speech against the live service (uses real keys) |

## Security notes

- Never commit `.env` files. They are ignored by `.gitignore`. Only the `.env.example` templates belong in the repository.
- Everything in `client/.env` is bundled into the public JavaScript at build time. Keep only identifiers such as the Firebase web config there, and never a secret key.
- Candidate API keys are kept in the server's memory for the interview and are not stored in the database.

## License

ISC (server package). Add a license for the project as a whole if you plan to distribute it.
