from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from app.database import Base, SessionLocal, engine
from app.routes.api import router as api_router
from app.routes.auth_routes import router as auth_router
from app.services.db_store import ensure_sqlite_columns

app = FastAPI(title="PocketPulse API")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.on_event("startup")
def on_startup() -> None:
    Base.metadata.create_all(bind=engine)
    db = SessionLocal()
    try:
        ensure_sqlite_columns(db)
    finally:
        db.close()


app.include_router(auth_router)
app.include_router(api_router)