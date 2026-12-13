import calendar
from datetime import date, datetime, timezone
from sqlalchemy import text
from sqlalchemy.orm import Session

from app.core.models import GoalCreate, TransactionCreate
from app.db_models import ChatMessage, Goal, RecurringBill, Transaction, User


def ensure_sqlite_columns(db: Session) -> None:
    try:
        cols = [row[1] for row in db.execute(text("PRAGMA table_info(users)")).fetchall()]
        if cols and "emergency_savings_paise" not in cols:
            db.execute(
                text("ALTER TABLE users ADD COLUMN emergency_savings_paise INTEGER NOT NULL DEFAULT 0")
            )
        if cols and "date_of_birth" not in cols:
            db.execute(
                text("ALTER TABLE users ADD COLUMN date_of_birth VARCHAR(20)")
            )
        if cols:
            db.commit()
    except Exception:
        db.rollback()


def calculate_age_from_dob(dob_str: str | None, today: date | None = None) -> int | None:
    if not dob_str:
        return None
    try:
        parts = dob_str.strip().split("-")
        if len(parts) != 3:
            return None
        birth = date(int(parts[0]), int(parts[1]), int(parts[2]))
        ref = today or datetime.now().date()
        age = ref.year - birth.year - ((ref.month, ref.day) < (birth.month, birth.day))
        return max(0, age)
    except Exception:
        return None


def _age_stage_info(age: int | None) -> dict:
    if age is None:
        return {
            "age": None,
            "age_stage_label": "Independence Builder",
            "age_focus_tip": (
                "Add your date of birth anytime to unlock age-tailored money guidance that evolves with you every year."
            ),
        }
    if age <= 20:
        return {
            "age": age,
            "age_stage_label": f"Age {age} • Foundation & Habits",
            "age_focus_tip": (
                f"At {age}, every small habit compounds—focus on knowing your daily limit, spotting impulse buys early, "
                f"and building your first emergency cushion."
            ),
        }
    if age <= 23:
        return {
            "age": age,
            "age_stage_label": f"Age {age} • Skill & Autonomy",
            "age_focus_tip": (
                f"At {age}, balance daily freedom with planned goals like courses, gear, or trips while keeping "
                f"fixed monthly bills covered."
            ),
        }
    return {
        "age": age,
        "age_stage_label": f"Age {age} • Financial Runway",
        "age_focus_tip": (
            f"At {age}, strengthen your emergency safety net, keep recurring commitments clear, and turn leftover "
            f"allowance or income into long-term freedom."
        ),
    }


def _infer_category(note: str, tx_type: str) -> str:
    if tx_type == "income":
        return "allowance_income"
    text_val = (note or "").lower()
    if any(k in text_val for k in ["biryani", "food", "snack", "coffee", "lunch", "dinner", "chai"]):
        return "food_dining"
    if any(k in text_val for k in ["auto", "metro", "cab", "uber", "ola", "bus", "petrol", "commute"]):
        return "commute"
    if any(k in text_val for k in ["netflix", "spotify", "youtube", "subscription"]):
        return "subscriptions"
    if any(k in text_val for k in ["book", "course", "print", "exam", "college"]):
        return "academics_work"
    if any(k in text_val for k in ["bill", "wifi", "electricity", "recharge"]):
        return "bills"
    if any(k in text_val for k in ["shoe", "shirt", "shop", "amazon", "flipkart"]):
        return "shopping"
    return "other"


def _build_date_cycle_info(now_dt: datetime | None = None) -> dict:
    today = (now_dt or datetime.now()).date()
    total_days = calendar.monthrange(today.year, today.month)[1]
    day_of_month = today.day
    days_left = max(1, total_days - day_of_month + 1)
    month_name = today.strftime("%B %Y")

    if day_of_month <= 10:
        phase = "early_month"
        date_tip = (
            f"Day {day_of_month} of {total_days} ({month_name}): Early in the month—pace your daily "
            f"spend so your budget stretches across all {days_left} remaining days."
        )
    elif day_of_month <= 20:
        phase = "mid_month"
        date_tip = (
            f"Day {day_of_month} of {total_days} ({month_name}): Mid-month checkpoint—check if your "
            f"actual spending matches your daily allowance for the remaining {days_left} days."
        )
    else:
        phase = "late_month"
        date_tip = (
            f"Day {day_of_month} of {total_days} ({month_name}): Final stretch ({days_left} days left)—keep "
            f"expenses tight so you finish the month comfortably without running short."
        )

    return {
        "cycle_label": f"{month_name} • Day {day_of_month}/{total_days}",
        "month_name": month_name,
        "day_of_month": day_of_month,
        "total_days_in_month": total_days,
        "days_left_in_cycle": days_left,
        "cycle_phase": phase,
        "date_suggestion": date_tip,
    }


def _build_smart_alerts(
    txs: list[Transaction],
    total_income_paise: int,
    current_balance_paise: int,
    days_left: int,
    month_name: str,
) -> list[dict]:
    alerts: list[dict] = []
    excluded = {"emergency_savings", "monthly_rollover"}

    if total_income_paise > 0:
        by_cat: dict[str, int] = {}
        for t in txs:
            if t.tx_type == "expense" and t.category not in excluded:
                cat = (t.category or "Other").strip() or "Other"
                by_cat[cat] = by_cat.get(cat, 0) + int(t.amount_paise or 0)

        for cat, spent_paise in sorted(by_cat.items(), key=lambda x: x[1], reverse=True):
            share_pct = round((spent_paise / total_income_paise) * 100, 1)
            if share_pct >= 35.0:
                alerts.append(
                    {
                        "type": "category_overspend",
                        "title": f"High spend in {cat} ({share_pct}% of budget)",
                        "message": (
                            f"You've spent ₹{spent_paise / 100.0:,.2f} on {cat}. "
                            f"Consider slowing down here for the remaining {days_left} days."
                        ),
                    }
                )

    if days_left <= 6 and current_balance_paise > 0:
        alerts.append(
            {
                "type": "month_end_rollover",
                "title": f"Month-End Rollover Ready ({month_name})",
                "message": (
                    f"You still have ₹{current_balance_paise / 100.0:,.2f} unspent with {days_left} "
                    f"day(s) left. Move leftover funds into your Emergency Savings cushion?"
                ),
            }
        )

    return alerts


def set_user_monthly_income(db: Session, user: User, monthly_income_rupees: float) -> dict:
    ensure_sqlite_columns(db)
    user.monthly_budget_paise = max(0, int(round(monthly_income_rupees * 100)))
    db.commit()
    db.refresh(user)
    return get_user_snapshot(db, user)


def update_user_dob(db: Session, user: User, date_of_birth: str | None) -> dict:
    ensure_sqlite_columns(db)
    user.date_of_birth = (date_of_birth or "").strip() or None
    db.commit()
    db.refresh(user)
    return get_user_snapshot(db, user)


def get_user_snapshot(db: Session, user: User) -> dict:
    ensure_sqlite_columns(db)
    cycle = _build_date_cycle_info()
    age_info = _age_stage_info(calculate_age_from_dob(user.date_of_birth))

    txs = db.query(Transaction).filter(Transaction.user_id == user.id).all()
    goals = db.query(Goal).filter(Goal.user_id == user.id).all()
    bills = (
        db.query(RecurringBill)
        .filter(RecurringBill.user_id == user.id)
        .order_by(RecurringBill.day_of_month.asc(), RecurringBill.id.asc())
        .all()
    )

    extra_income_paise = sum(t.amount_paise for t in txs if t.tx_type == "income")
    total_expenses_paise = sum(t.amount_paise for t in txs if t.tx_type == "expense")
    base_income_paise = user.monthly_budget_paise
    total_income_paise = base_income_paise + extra_income_paise
    locked_paise = sum(g.locked_monthly_paise for g in goals)
    active_bills_paise = sum(b.amount_paise for b in bills if b.is_active)
    current_balance_paise = total_income_paise - total_expenses_paise
    emergency_paise = int(user.emergency_savings_paise or 0)
    goals_saved_paise = sum(g.saved_paise for g in goals)
    goals_target_paise = sum(g.target_paise for g in goals)

    days_left = cycle["days_left_in_cycle"]
    total_days = cycle["total_days_in_month"]
    day_of_month = cycle["day_of_month"]
    reserved_paise = locked_paise + active_bills_paise
    spendable_pool_paise = max(0, current_balance_paise - reserved_paise)
    safe_today_paise = spendable_pool_paise / days_left

    baseline_pool_paise = max(0, base_income_paise - reserved_paise)
    baseline_daily_rupees = round((baseline_pool_paise / total_days) / 100.0, 2)
    safe_today_rupees = round(safe_today_paise / 100.0, 2)

    first_name = (user.name or "").strip().split()[0] if (user.name or "").strip() else "there"
    user_age = age_info.get("age")

    spendable_rupees = round(spendable_pool_paise / 100.0, 2)
    spent_rupees = round(total_expenses_paise / 100.0, 2)
    elapsed_days = max(1, day_of_month)
    avg_daily_spend = spent_rupees / elapsed_days

    if base_income_paise <= 0:
        pace_guidance = (
            f"Hey {first_name}, add your monthly allowance or income to unlock a daily spending guide "
            f"for {cycle['month_name']}."
        )
    elif spendable_rupees <= 0:
        pace_guidance = (
            f"Hey {first_name}, your free monthly pool is fully spoken for right now—pause non-essential "
            f"spends for the remaining {days_left} day(s) or lean on your emergency cushion only if urgent."
        )
    elif safe_today_rupees < baseline_daily_rupees * 0.5:
        stage_note = (
            " Early independence is all about pacing small daily treats so month-end stays stress-free."
            if user_age is not None and user_age <= 20
            else " Keeping daily spends light now protects your freedom through the rest of the month."
        )
        pace_guidance = (
            f"Hey {first_name}, you have ₹{spendable_rupees:,.2f} free across {days_left} day(s)—about "
            f"₹{safe_today_rupees:,.2f}/day (down from a ₹{baseline_daily_rupees:,.2f}/day start).{stage_note}"
        )
    elif safe_today_rupees < baseline_daily_rupees - 1.0:
        pace_guidance = (
            f"Hey {first_name}, you're averaging ~₹{avg_daily_spend:,.2f}/day so far, leaving "
            f"₹{safe_today_rupees:,.2f}/day over the next {days_left} day(s) so you don't run dry early."
        )
    else:
        pace_guidance = (
            f"Nice pacing, {first_name}—you have ₹{safe_today_rupees:,.2f}/day available across the "
            f"next {days_left} day(s) in {cycle['month_name']}."
        )

    smart_alerts = _build_smart_alerts(
        txs=txs,
        total_income_paise=total_income_paise,
        current_balance_paise=current_balance_paise,
        days_left=days_left,
        month_name=cycle["month_name"],
    )

    return {
        **cycle,
        **age_info,
        "user_name": user.name,
        "date_of_birth": user.date_of_birth,
        "needs_income_setup": base_income_paise <= 0,
        "monthly_income_rupees": round(base_income_paise / 100.0, 2),
        "baseline_daily_rupees": baseline_daily_rupees,
        "pace_guidance": pace_guidance,
        "current_balance_rupees": round(current_balance_paise / 100.0, 2),
        "total_income_rupees": round(total_income_paise / 100.0, 2),
        "total_expenses_rupees": round(total_expenses_paise / 100.0, 2),
        "locked_savings_rupees": round(locked_paise / 100.0, 2),
        "recurring_bills_rupees": round(active_bills_paise / 100.0, 2),
        "emergency_savings_rupees": round(emergency_paise / 100.0, 2),
        "goals_saved_rupees": round(goals_saved_paise / 100.0, 2),
        "goals_target_rupees": round(goals_target_paise / 100.0, 2),
        "safe_to_spend_today_rupees": safe_today_rupees,
        "alerts": smart_alerts,
        "recurring_bills": [
            {
                "id": b.id,
                "title": b.title,
                "amount_rupees": round(b.amount_paise / 100.0, 2),
                "category": b.category,
                "day_of_month": b.day_of_month,
                "is_active": b.is_active,
            }
            for b in bills
        ],
        "goals": [
            {
                "id": g.id,
                "title": g.title,
                "target_rupees": round(g.target_paise / 100.0, 2),
                "saved_rupees": round(g.saved_paise / 100.0, 2),
                "locked_monthly_rupees": round(g.locked_monthly_paise / 100.0, 2),
                "is_completed": g.is_completed,
            }
            for g in goals
        ],
    }


def add_recurring_bill(
    db: Session,
    user: User,
    title: str,
    amount_rupees: float,
    category: str = "bills",
    day_of_month: int = 1,
) -> dict:
    bill = RecurringBill(
        user_id=user.id,
        title=title.strip(),
        amount_paise=max(1, int(round(amount_rupees * 100))),
        category=(category or "bills").strip() or "bills",
        day_of_month=max(1, min(31, int(day_of_month or 1))),
        is_active=True,
    )
    db.add(bill)
    db.commit()
    db.refresh(bill)
    return {
        "id": bill.id,
        "title": bill.title,
        "amount_rupees": round(bill.amount_paise / 100.0, 2),
        "category": bill.category,
        "day_of_month": bill.day_of_month,
        "is_active": bill.is_active,
    }


def toggle_recurring_bill(db: Session, user: User, bill_id: int) -> dict | None:
    bill = db.query(RecurringBill).filter(RecurringBill.id == bill_id, RecurringBill.user_id == user.id).first()
    if not bill:
        return None
    bill.is_active = not bool(bill.is_active)
    db.commit()
    db.refresh(bill)
    return {
        "id": bill.id,
        "title": bill.title,
        "amount_rupees": round(bill.amount_paise / 100.0, 2),
        "category": bill.category,
        "day_of_month": bill.day_of_month,
        "is_active": bill.is_active,
    }


def delete_recurring_bill(db: Session, user: User, bill_id: int) -> bool:
    bill = db.query(RecurringBill).filter(RecurringBill.id == bill_id, RecurringBill.user_id == user.id).first()
    if not bill:
        return False
    db.delete(bill)
    db.commit()
    return True


def deposit_emergency_savings(db: Session, user: User, amount_rupees: float, note: str | None = None) -> dict:
    ensure_sqlite_columns(db)
    amt_paise = max(1, int(round(amount_rupees * 100)))
    user.emergency_savings_paise = int(user.emergency_savings_paise or 0) + amt_paise
    tx = Transaction(
        user_id=user.id,
        tx_type="expense",
        amount_paise=amt_paise,
        category="emergency_savings",
        note=(note or "Added to emergency savings").strip(),
        created_at=datetime.now(timezone.utc),
    )
    db.add(tx)
    db.commit()
    db.refresh(user)
    return get_user_snapshot(db, user)


def rollover_leftover_to_savings(db: Session, user: User, amount_rupees: float | None = None) -> dict:
    ensure_sqlite_columns(db)
    snap = get_user_snapshot(db, user)
    available_paise = max(0, int(round(snap["current_balance_rupees"] * 100)))

    if amount_rupees is not None:
        requested_paise = max(1, int(round(amount_rupees * 100)))
        move_paise = min(available_paise, requested_paise)
    else:
        move_paise = available_paise

    if move_paise <= 0:
        raise ValueError("No leftover monthly balance available to roll over.")

    user.emergency_savings_paise = int(user.emergency_savings_paise or 0) + move_paise
    tx = Transaction(
        user_id=user.id,
        tx_type="expense",
        amount_paise=move_paise,
        category="monthly_rollover",
        note=f"Month-end leftover rolled over to savings ({snap['month_name']})",
        created_at=datetime.now(timezone.utc),
    )
    db.add(tx)
    db.commit()
    db.refresh(user)
    return {
        "rolled_over_rupees": round(move_paise / 100.0, 2),
        "snapshot": get_user_snapshot(db, user),
    }


def add_user_transaction(db: Session, user: User, payload: TransactionCreate) -> Transaction:
    amount_paise = int(round(payload.amount_rupees * 100))
    category = payload.category or _infer_category(payload.note, payload.tx_type)
    tx = Transaction(
        user_id=user.id,
        tx_type=payload.tx_type,
        amount_paise=amount_paise,
        category=category,
        note=payload.note,
        created_at=datetime.now(timezone.utc),
    )
    db.add(tx)
    db.commit()
    db.refresh(tx)
    return tx


def add_user_goal(db: Session, user: User, payload: GoalCreate) -> dict:
    goal = Goal(
        user_id=user.id,
        title=payload.title,
        target_paise=int(round(payload.target_rupees * 100)),
        saved_paise=0,
        locked_monthly_paise=int(round(payload.locked_monthly_rupees * 100)),
        is_completed=False,
    )
    db.add(goal)
    db.commit()
    db.refresh(goal)
    return {
        "id": goal.id,
        "title": goal.title,
        "target_rupees": round(goal.target_paise / 100.0, 2),
        "saved_rupees": round(goal.saved_paise / 100.0, 2),
        "locked_monthly_rupees": round(goal.locked_monthly_paise / 100.0, 2),
        "is_completed": goal.is_completed,
    }


def simulate_user_purchase(db: Session, user: User, amount_rupees: float) -> dict:
    snap = get_user_snapshot(db, user)
    days_left = max(1, snap["days_left_in_cycle"])
    new_balance = snap["current_balance_rupees"] - amount_rupees
    new_spendable = max(0.0, new_balance - snap["locked_savings_rupees"] - snap["recurring_bills_rupees"])
    new_safe_today = round(new_spendable / days_left, 2)
    return {
        "purchase_rupees": round(amount_rupees, 2),
        "current_safe_to_spend_today_rupees": snap["safe_to_spend_today_rupees"],
        "projected_safe_to_spend_today_rupees": new_safe_today,
        "projected_balance_rupees": round(new_balance, 2),
    }


def save_chat_message(db: Session, user_id: int, thread_id: str, role: str, content: str) -> ChatMessage:
    msg = ChatMessage(
        user_id=user_id,
        thread_id=thread_id,
        role=role,
        content=content,
        created_at=datetime.now(timezone.utc),
    )
    db.add(msg)
    db.commit()
    db.refresh(msg)
    return msg


def get_chat_history(db: Session, user_id: int, thread_id: str | None = None) -> list[dict]:
    query = db.query(ChatMessage).filter(ChatMessage.user_id == user_id)
    if thread_id:
        query = query.filter(ChatMessage.thread_id == thread_id)
    rows = query.order_by(ChatMessage.id.asc()).all()
    return [
        {
            "id": r.id,
            "thread_id": r.thread_id,
            "role": r.role,
            "content": r.content,
            "created_at": r.created_at.isoformat(),
        }
        for r in rows
    ]


def delete_chat_history(db: Session, user_id: int, thread_id: str | None = None) -> int:
    query = db.query(ChatMessage).filter(ChatMessage.user_id == user_id)
    if thread_id:
        query = query.filter(ChatMessage.thread_id == thread_id)
    deleted = query.delete(synchronize_session=False)
    db.commit()
    return deleted


def update_user_goal(
    db: Session,
    user: User,
    goal_id: int,
    title: str | None = None,
    target_rupees: float | None = None,
    locked_monthly_rupees: float | None = None,
    saved_rupees: float | None = None,
    add_saved_rupees: float | None = None,
) -> dict | None:
    goal = db.query(Goal).filter(Goal.id == goal_id, Goal.user_id == user.id).first()
    if not goal:
        return None

    if title is not None and title.strip():
        goal.title = title.strip()
    if target_rupees is not None:
        goal.target_paise = max(100, int(round(target_rupees * 100)))
    if locked_monthly_rupees is not None:
        goal.locked_monthly_rupees = max(0, int(round(locked_monthly_rupees * 100)))
    if saved_rupees is not None:
        goal.saved_paise = max(0, int(round(saved_rupees * 100)))
    if add_saved_rupees is not None:
        goal.saved_paise = max(0, goal.saved_paise + int(round(add_saved_rupees * 100)))

    goal.is_completed = goal.saved_paise >= goal.target_paise
    db.commit()
    db.refresh(goal)
    return {
        "id": goal.id,
        "title": goal.title,
        "target_rupees": round(goal.target_paise / 100.0, 2),
        "saved_rupees": round(goal.saved_paise / 100.0, 2),
        "locked_monthly_rupees": round(goal.locked_monthly_paise / 100.0, 2),
        "is_completed": goal.is_completed,
    }


def delete_user_goal(db: Session, user: User, goal_id: int) -> bool:
    goal = db.query(Goal).filter(Goal.id == goal_id, Goal.user_id == user.id).first()
    if not goal:
        return False
    db.delete(goal)
    db.commit()
    return True