from datetime import date, datetime
from typing import Literal
from pydantic import BaseModel, Field


CategoryType = Literal[
    "food_dining",
    "commute",
    "subscriptions",
    "shopping",
    "academics_work",
    "bills",
    "allowance_income",
    "other",
]


class SignupRequest(BaseModel):
    name: str = Field(..., min_length=1, max_length=120)
    email: str = Field(..., min_length=3, max_length=255)
    password: str = Field(..., min_length=6, max_length=128)
    date_of_birth: date | None = None


class LoginRequest(BaseModel):
    email: str = Field(..., min_length=3, max_length=255)
    password: str = Field(..., min_length=6, max_length=128)


class TransactionCreate(BaseModel):
    tx_type: Literal["income", "expense"] = "expense"
    amount_rupees: float = Field(..., gt=0, description="Amount in INR")
    category: CategoryType | None = None
    note: str = Field(..., min_length=1, max_length=200)


class TransactionRecord(BaseModel):
    id: str
    tx_type: Literal["income", "expense"]
    amount_paise: int
    category: CategoryType
    note: str
    created_at: datetime


class GoalCreate(BaseModel):
    title: str = Field(..., min_length=2, max_length=80)
    target_rupees: float = Field(..., gt=0)
    locked_monthly_rupees: float = Field(default=0.0, ge=0)
    target_date: date


class GoalRecord(BaseModel):
    id: str
    title: str
    target_paise: int
    saved_paise: int
    locked_monthly_paise: int
    target_date: date


class QuickTextRequest(BaseModel):
    text: str = Field(..., min_length=2, max_length=300)


class AgentChatRequest(BaseModel):
    thread_id: str = Field(default="default-session", min_length=1, max_length=100)
    message: str = Field(..., min_length=1, max_length=1000)