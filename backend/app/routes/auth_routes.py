from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy.orm import Session

from app.auth import create_access_token, get_current_user, hash_password, verify_password
from app.core.models import LoginRequest, SignupRequest
from app.database import get_db
from app.db_models import User
from app.services.db_store import ensure_sqlite_columns

router = APIRouter(prefix="/api/v1/auth", tags=["auth"])


@router.post("/signup", status_code=status.HTTP_201_CREATED)
def signup(req: SignupRequest, db: Session = Depends(get_db)) -> dict:
    ensure_sqlite_columns(db)
    email_norm = req.email.lower().strip()
    existing = db.query(User).filter(User.email == email_norm).first()
    if existing:
        raise HTTPException(status_code=400, detail="Email is already registered")

    dob_clean = req.date_of_birth.isoformat() if req.date_of_birth else None

    user = User(
        name=req.name.strip(),
        email=email_norm,
        password_hash=hash_password(req.password),
        date_of_birth=dob_clean,
        monthly_budget_paise=0,
        emergency_savings_paise=0,
    )
    db.add(user)
    db.commit()
    db.refresh(user)

    token = create_access_token(user.id)
    return {
        "access_token": token,
        "token_type": "bearer",
        "user": {
            "id": user.id,
            "name": user.name,
            "email": user.email,
            "date_of_birth": user.date_of_birth,
            "monthly_budget_paise": user.monthly_budget_paise,
        },
    }


@router.post("/login")
def login(req: LoginRequest, db: Session = Depends(get_db)) -> dict:
    ensure_sqlite_columns(db)
    email_norm = req.email.lower().strip()
    user = db.query(User).filter(User.email == email_norm).first()
    if not user or not verify_password(req.password, user.password_hash):
        raise HTTPException(status_code=401, detail="Invalid email or password")

    token = create_access_token(user.id)
    return {
        "access_token": token,
        "token_type": "bearer",
        "user": {
            "id": user.id,
            "name": user.name,
            "email": user.email,
            "date_of_birth": user.date_of_birth,
            "monthly_budget_paise": user.monthly_budget_paise,
        },
    }


@router.get("/me")
def me(current_user: User = Depends(get_current_user)) -> dict:
    return {
        "id": current_user.id,
        "name": current_user.name,
        "email": current_user.email,
        "date_of_birth": current_user.date_of_birth,
        "monthly_budget_paise": current_user.monthly_budget_paise,
    }