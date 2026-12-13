# PocketPulse

PocketPulse is a full-stack financial independence coach web application built for young adults (ages 18–25), featuring a FastAPI backend, SQLite persistence, and a vanilla HTML/CSS/JavaScript frontend.

## Live Demo

- **Web App (Frontend):** [https://pocketpulse-frontend.onrender.com/](https://pocketpulse-frontend.onrender.com/)
- **API Docs (Backend Swagger):** [https://pocketpulse-fx89.onrender.com/docs](https://pocketpulse-fx89.onrender.com/docs)

> **Note:** Both services are hosted on Render's free tier, so the first request after an idle period may take ~50–60 seconds while the backend instance wakes up.

## Key Features
- **Safe-to-Spend & Budgeting:** Track monthly income, log expenses and extra income, and manage recurring bills.
- **Goals & Milestone Celebrations:** Create savings/independence goals with progress tracking and completion highlights.
- **History, Auto-Lock & CSV Export:** Review activity history, use Smart Auto-Lock controls, and export transaction data as CSV.
- **AI Money Coach & Voice Playback:** Ask financial questions with sentence-paced voice responses.
- **Light / Dark Theme:** Switch display themes seamlessly in the UI.

## Project Structure
```text
PocketPulse/
├── backend/
│   └── app/
│       ├── agents/
│       ├── core/
│       ├── routes/
│       ├── services/
│       ├── auth.py
│       ├── database.py
│       ├── db_models.py
│       ├── main.py
│       └── requirements.txt
├── frontend/
│   ├── app.js
│   ├── index.html
│   └── style.css
├── .env.example
└── .gitignore
```

## Local Setup

### 1. Environment Variables
Copy `.env.example` to `.env` in the project root and fill in your values (never commit `.env`):

```env
GEMINI_API_KEY=your_gemini_api_key
JWT_SECRET_KEY=your_generated_jwt_secret
DATABASE_URL=sqlite:///./pocketpulse.db
```

### 2. Run the Backend (FastAPI)
From `PocketPulse` with your virtual environment activated:

```powershell
pip install -r backend/requirements.txt
$env:PYTHONPATH="backend"
uvicorn app.main:app --reload --port 8000
```

### 3. Run the Frontend
Serve the `frontend/` folder over HTTP (for example on port `5501`) and open it in your browser, ensuring `API_BASE` in `frontend/app.js` points to `http://127.0.0.1:8000/api/v1` for local development.
