from collections import defaultdict

from fastapi import APIRouter, Depends, HTTPException, Query
from langchain_core.messages import HumanMessage
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from app.agents.money_coach import coach_graph
from app.auth import get_current_user
from app.core.models import (
    AgentChatRequest,
    GoalCreate,
    TransactionCreate,
)
from app.database import get_db
from app.db_models import Transaction, User
from app.services.db_store import (
    add_recurring_bill,
    add_user_goal,
    add_user_transaction,
    delete_chat_history,
    delete_recurring_bill,
    delete_user_goal,
    deposit_emergency_savings,
    get_chat_history,
    get_user_snapshot,
    rollover_leftover_to_savings,
    save_chat_message,
    set_user_monthly_income,
    toggle_recurring_bill,
    update_user_dob,
    update_user_goal,
)

router = APIRouter(prefix="/api/v1", tags=["pocketpulse"])


class IncomeUpdateRequest(BaseModel):
    monthly_income_rupees: float = Field(..., gt=0)


class DobUpdateRequest(BaseModel):
    date_of_birth: str | None = Field(default=None, max_length=20)


class SavingsDepositRequest(BaseModel):
    amount_rupees: float = Field(..., gt=0)
    note: str | None = None


class SavingsRolloverRequest(BaseModel):
    amount_rupees: float | None = Field(default=None, gt=0)


class RecurringBillCreateRequest(BaseModel):
    title: str = Field(..., min_length=1, max_length=120)
    amount_rupees: float = Field(..., gt=0)
    category: str = Field(default="bills", max_length=60)
    day_of_month: int = Field(default=1, ge=1, le=31)


class GoalUpdateRequest(BaseModel):
    title: str | None = None
    target_rupees: float | None = Field(default=None, gt=0)
    locked_monthly_rupees: float | None = Field(default=None, ge=0)
    saved_rupees: float | None = Field(default=None, ge=0)
    add_saved_rupees: float | None = Field(default=None, gt=0)


def _extract_reply_text(raw_content) -> str:
    if isinstance(raw_content, str):
        return raw_content
    if isinstance(raw_content, list):
        parts = []
        for item in raw_content:
            if isinstance(item, str):
                parts.append(item)
            elif isinstance(item, dict) and isinstance(item.get("text"), str):
                parts.append(item["text"])
        return "\n\n".join(parts).strip() or "Done."
    return str(raw_content)


def _build_mentality_hint(recent_msgs: list[dict]) -> str:
    user_texts = [m["content"].lower() for m in recent_msgs if m.get("role") == "user"]
    if not user_texts:
        return "New conversationalist; keep guidance encouraging, clear, and practical."
    joined = " ".join(user_texts[-8:])
    if any(w in joined for w in ["impulse", "cant stop", "can't stop", "overspent", "bought", "splurge", "snack", "party"]):
        return "User often reflects on impulse or social spending—give supportive, non-judgmental pacing and practical trade-offs."
    if any(w in joined for w in ["save", "saving", "independent", "future", "invest", "goal"]):
        return "User shows strong interest in saving and independence—reinforce momentum and show concrete ways to grow their cushion."
    return "User checks in on daily limits and decisions—give direct, empowering guidance tied to their numbers."


@router.put("/income")
def update_monthly_income(
    payload: IncomeUpdateRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict:
    return set_user_monthly_income(db, current_user, payload.monthly_income_rupees)


@router.put("/profile/dob")
def set_date_of_birth(
    payload: DobUpdateRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict:
    return update_user_dob(db, current_user, payload.date_of_birth)


@router.get("/snapshot")
def get_snapshot(
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict:
    return get_user_snapshot(db, current_user)


@router.post("/savings/deposit")
def add_savings_deposit(
    payload: SavingsDepositRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict:
    return deposit_emergency_savings(db, current_user, payload.amount_rupees, payload.note)


@router.post("/savings/rollover")
def rollover_savings(
    payload: SavingsRolloverRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict:
    try:
        return rollover_leftover_to_savings(db, current_user, payload.amount_rupees)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@router.post("/recurring-bills", status_code=201)
def create_recurring_bill(
    payload: RecurringBillCreateRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict:
    bill = add_recurring_bill(
        db=db,
        user=current_user,
        title=payload.title,
        amount_rupees=payload.amount_rupees,
        category=payload.category,
        day_of_month=payload.day_of_month,
    )
    return {
        "bill": bill,
        "snapshot": get_user_snapshot(db, current_user),
    }


@router.put("/recurring-bills/{bill_id}/toggle")
def toggle_bill_status(
    bill_id: int,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict:
    bill = toggle_recurring_bill(db, current_user, bill_id)
    if not bill:
        raise HTTPException(status_code=404, detail="Recurring bill not found")
    return {
        "bill": bill,
        "snapshot": get_user_snapshot(db, current_user),
    }


@router.delete("/recurring-bills/{bill_id}")
def remove_recurring_bill(
    bill_id: int,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict:
    deleted = delete_recurring_bill(db, current_user, bill_id)
    if not deleted:
        raise HTTPException(status_code=404, detail="Recurring bill not found")
    return {
        "deleted": True,
        "bill_id": bill_id,
        "snapshot": get_user_snapshot(db, current_user),
    }


@router.get("/analytics/categories")
def get_category_breakdown(
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict:
    txs = (
        db.query(Transaction)
        .filter(Transaction.user_id == current_user.id, Transaction.tx_type == "expense")
        .all()
    )
    totals_paise: dict[str, int] = defaultdict(int)
    total_expense_paise = 0

    for t in txs:
        cat = (t.category or "Other").strip() or "Other"
        amt = int(t.amount_paise or 0)
        totals_paise[cat] += amt
        total_expense_paise += amt

    categories = [
        {
            "category": cat,
            "amount_rupees": round(paise / 100.0, 2),
            "percentage": round((paise / total_expense_paise) * 100, 1) if total_expense_paise > 0 else 0.0,
        }
        for cat, paise in sorted(totals_paise.items(), key=lambda x: x[1], reverse=True)
    ]

    return {
        "total_expense_rupees": round(total_expense_paise / 100.0, 2),
        "categories": categories,
    }


@router.get("/transactions")
def list_transactions(
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> list[dict]:
    txs = (
        db.query(Transaction)
        .filter(Transaction.user_id == current_user.id)
        .order_by(Transaction.id.desc())
        .all()
    )
    return [
        {
            "id": t.id,
            "tx_type": t.tx_type,
            "amount_paise": t.amount_paise,
            "amount_rupees": round(t.amount_paise / 100.0, 2),
            "category": t.category,
            "note": t.note,
        }
        for t in txs
    ]


@router.post("/transactions", status_code=201)
def create_transaction(
    payload: TransactionCreate,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict:
    t = add_user_transaction(db, current_user, payload)
    return {
        "id": t.id,
        "tx_type": t.tx_type,
        "amount_paise": t.amount_paise,
        "amount_rupees": round(t.amount_paise / 100.0, 2),
        "category": t.category,
        "note": t.note,
    }


@router.delete("/transactions/{transaction_id}")
def remove_transaction(
    transaction_id: int,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict:
    tx = (
        db.query(Transaction)
        .filter(Transaction.id == transaction_id, Transaction.user_id == current_user.id)
        .first()
    )
    if not tx:
        raise HTTPException(status_code=404, detail="Transaction not found")
    db.delete(tx)
    db.commit()
    return {
        "deleted": True,
        "transaction_id": transaction_id,
        "snapshot": get_user_snapshot(db, current_user),
    }


@router.post("/goals", status_code=201)
def create_goal(
    payload: GoalCreate,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict:
    return add_user_goal(db, current_user, payload)


@router.put("/goals/{goal_id}")
def edit_goal(
    goal_id: int,
    payload: GoalUpdateRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict:
    updated = update_user_goal(
        db=db,
        user=current_user,
        goal_id=goal_id,
        title=payload.title,
        target_rupees=payload.target_rupees,
        locked_monthly_rupees=payload.locked_monthly_rupees,
        saved_rupees=payload.saved_rupees,
        add_saved_rupees=payload.add_saved_rupees,
    )
    if not updated:
        raise HTTPException(status_code=404, detail="Goal not found")
    return {
        "goal": updated,
        "snapshot": get_user_snapshot(db, current_user),
    }


@router.delete("/goals/{goal_id}")
def remove_goal(
    goal_id: int,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict:
    deleted = delete_user_goal(db, current_user, goal_id)
    if not deleted:
        raise HTTPException(status_code=404, detail="Goal not found")
    return {
        "deleted": True,
        "goal_id": goal_id,
        "snapshot": get_user_snapshot(db, current_user),
    }


@router.get("/agent/history")
def fetch_agent_history(
    thread_id: str | None = Query(default=None),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict:
    return {
        "messages": get_chat_history(db, current_user.id, thread_id),
    }


@router.delete("/agent/history")
def clear_agent_history(
    thread_id: str | None = Query(default=None),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict:
    deleted_count = delete_chat_history(db, current_user.id, thread_id)
    return {"deleted": deleted_count, "status": "cleared"}


@router.post("/agent/chat")
def chat_with_coach(
    payload: AgentChatRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict:
    snap = get_user_snapshot(db, current_user)
    history_before = get_chat_history(db, current_user.id, payload.thread_id)
    mentality_hint = _build_mentality_hint(history_before)

    age_line = (
        f"User age: {snap['age']} ({snap['age_stage_label']}). "
        if snap.get("age") is not None
        else "User age: not provided yet. "
    )
    context_prefix = (
        f"[Context for Coach — {age_line}Mentality pattern: {mentality_hint} "
        f"Current Safe-to-Spend: ₹{snap['safe_to_spend_today_rupees']:.2f}/day, "
        f"Leftover balance: ₹{snap['current_balance_rupees']:.2f}, "
        f"Emergency Savings: ₹{snap['emergency_savings_rupees']:.2f}. "
        f"Adapt your tone and advice to age 18-25 financial independence and their chat style without repeating raw bracket tags.]\n"
        f"User message: {payload.message}"
    )

    scoped_thread = f"user-{current_user.id}:{payload.thread_id}"
    config = {
        "configurable": {
            "thread_id": scoped_thread,
            "user_id": current_user.id,
        }
    }
    save_chat_message(db, current_user.id, payload.thread_id, "user", payload.message)

    result = coach_graph.invoke(
        {"messages": [HumanMessage(content=context_prefix)]},
        config=config,
    )
    final_msg = result["messages"][-1]
    reply_text = _extract_reply_text(final_msg.content)

    save_chat_message(db, current_user.id, payload.thread_id, "assistant", reply_text)

    return {
        "thread_id": payload.thread_id,
        "reply": reply_text,
        "snapshot": get_user_snapshot(db, current_user),
    }