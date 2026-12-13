from datetime import date, datetime, timezone
from uuid import uuid4

from app.core.models import (
    CategoryType,
    GoalCreate,
    GoalRecord,
    TransactionCreate,
    TransactionRecord,
)


def rupees_to_paise(amount_rupees: float) -> int:
    return round(amount_rupees * 100)


def paise_to_rupees(amount_paise: int) -> float:
    return round(amount_paise / 100, 2)


def categorize_note(note: str, tx_type: str) -> CategoryType:
    if tx_type == "income":
        return "allowance_income"

    text = note.lower()
    if any(word in text for word in ["biryani", "coffee", "lunch", "dinner", "snack", "food", "swiggy", "zomato"]):
        return "food_dining"
    if any(word in text for word in ["auto", "metro", "cab", "uber", "ola", "bus", "petrol", "train"]):
        return "commute"
    if any(word in text for word in ["netflix", "spotify", "youtube", "chatgpt", "subscription", "plan"]):
        return "subscriptions"
    if any(word in text for word in ["book", "print", "exam", "course", "notebook", "lab"]):
        return "academics_work"
    if any(word in text for word in ["recharge", "wifi", "electricity", "bill", "rent"]):
        return "bills"
    if any(word in text for word in ["shirt", "shoes", "amazon", "flipkart", "clothes", "shop"]):
        return "shopping"
    return "other"


class FinanceStore:
    def __init__(self) -> None:
        today = date.today()
        # Default 30-day cycle with a ₹6,000 student/intern starting allowance
        self.cycle_label: str = "Current Cycle"
        self.starting_balance_paise: int = 600_000  # ₹6,000
        self.cycle_start: date = today
        self.cycle_end: date = date.fromordinal(today.toordinal() + 29)
        self.transactions: list[TransactionRecord] = []
        self.goals: list[GoalRecord] = [
            GoalRecord(
                id="goal-emergency",
                title="Emergency Buffer",
                target_paise=500_000,         # ₹5,000
                saved_paise=100_000,          # ₹1,000
                locked_monthly_paise=100_000, # ₹1,000 reserved this cycle
                target_date=date.fromordinal(today.toordinal() + 90),
            )
        ]

    def add_transaction(self, payload: TransactionCreate) -> TransactionRecord:
        category = payload.category or categorize_note(payload.note, payload.tx_type)
        record = TransactionRecord(
            id=str(uuid4()),
            tx_type=payload.tx_type,
            amount_paise=rupees_to_paise(payload.amount_rupees),
            category=category,
            note=payload.note.strip(),
            created_at=datetime.now(timezone.utc),
        )
        self.transactions.append(record)
        return record

    def add_goal(self, payload: GoalCreate) -> GoalRecord:
        goal = GoalRecord(
            id=str(uuid4()),
            title=payload.title.strip(),
            target_paise=rupees_to_paise(payload.target_rupees),
            saved_paise=0,
            locked_monthly_paise=rupees_to_paise(payload.locked_monthly_rupees),
            target_date=payload.target_date,
        )
        self.goals.append(goal)
        return goal

    def get_snapshot(self) -> dict:
        income_paise = sum(t.amount_paise for t in self.transactions if t.tx_type == "income")
        expense_paise = sum(t.amount_paise for t in self.transactions if t.tx_type == "expense")
        locked_savings_paise = sum(g.locked_monthly_paise for g in self.goals)

        current_balance_paise = self.starting_balance_paise + income_paise - expense_paise
        spendable_pool_paise = current_balance_paise - locked_savings_paise

        days_left = max((self.cycle_end - date.today()).days + 1, 1)
        safe_to_spend_today_paise = spendable_pool_paise // days_left

        by_category: dict[str, float] = {}
        for t in self.transactions:
            if t.tx_type == "expense":
                by_category[t.category] = round(
                    by_category.get(t.category, 0.0) + paise_to_rupees(t.amount_paise),
                    2,
                )

        return {
            "cycle_label": self.cycle_label,
            "days_left_in_cycle": days_left,
            "current_balance_rupees": paise_to_rupees(current_balance_paise),
            "total_income_rupees": paise_to_rupees(income_paise),
            "total_expenses_rupees": paise_to_rupees(expense_paise),
            "locked_savings_rupees": paise_to_rupees(locked_savings_paise),
            "safe_to_spend_today_rupees": paise_to_rupees(safe_to_spend_today_paise),
            "expenses_by_category_rupees": by_category,
            "goals": [
                {
                    "id": g.id,
                    "title": g.title,
                    "target_rupees": paise_to_rupees(g.target_paise),
                    "saved_rupees": paise_to_rupees(g.saved_paise),
                    "locked_monthly_rupees": paise_to_rupees(g.locked_monthly_paise),
                }
                for g in self.goals
            ],
        }

    def simulate_purchase(self, amount_rupees: float) -> dict:
        snap = self.get_snapshot()
        days_left = snap["days_left_in_cycle"]
        current_daily = snap["safe_to_spend_today_rupees"]
        remaining_after_purchase = round(
            snap["current_balance_rupees"] - snap["locked_savings_rupees"] - amount_rupees,
            2,
        )
        new_daily = round(remaining_after_purchase / days_left, 2)
        return {
            "purchase_rupees": round(amount_rupees, 2),
            "previous_safe_to_spend_today_rupees": current_daily,
            "new_safe_to_spend_today_rupees": new_daily,
            "daily_drop_rupees": round(current_daily - new_daily, 2),
            "stays_above_zero_today": new_daily >= 0,
        }


store = FinanceStore()