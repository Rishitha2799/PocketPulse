import os
from pathlib import Path
from typing import Annotated, TypedDict

from dotenv import load_dotenv
from langchain_core.messages import BaseMessage, SystemMessage
from langchain_core.runnables import RunnableConfig
from langchain_core.tools import tool
from langchain_google_genai import ChatGoogleGenerativeAI
from langgraph.checkpoint.memory import MemorySaver
from langgraph.graph import END, START, StateGraph
from langgraph.graph.message import add_messages
from langgraph.prebuilt import ToolNode, tools_condition

from app.core.models import TransactionCreate
from app.database import SessionLocal
from app.db_models import User
from app.services.db_store import add_user_transaction, get_user_snapshot, simulate_user_purchase

ENV_PATH = Path(__file__).resolve().parents[2] / ".env"
load_dotenv(dotenv_path=ENV_PATH)


class CoachState(TypedDict):
    messages: Annotated[list[BaseMessage], add_messages]


def _load_user_and_db(config: RunnableConfig):
    configurable = (config or {}).get("configurable", {})
    user_id = configurable.get("user_id")
    db = SessionLocal()
    user = db.query(User).filter(User.id == user_id).first() if user_id else None
    return db, user


@tool
def get_my_money_snapshot(config: RunnableConfig) -> dict:
    """Get the user's current balance, expenses, locked savings goals, and Safe-to-Spend Today in INR."""
    db, user = _load_user_and_db(config)
    try:
        if not user:
            return {"error": "Authenticated user context missing."}
        return get_user_snapshot(db, user)
    finally:
        db.close()


@tool
def log_expense(
    amount_rupees: float,
    note: str,
    config: RunnableConfig,
    category: str | None = None,
) -> dict:
    """Log an expense in INR (rupees) with a short note and optional category."""
    db, user = _load_user_and_db(config)
    try:
        if not user:
            return {"error": "Authenticated user context missing."}
        allowed = {
            "food_dining",
            "commute",
            "subscriptions",
            "shopping",
            "academics_work",
            "bills",
            "allowance_income",
            "other",
        }
        clean_cat = category if category in allowed else None
        tx = add_user_transaction(
            db,
            user,
            TransactionCreate(
                tx_type="expense",
                amount_rupees=amount_rupees,
                note=note,
                category=clean_cat,  # type: ignore[arg-type]
            ),
        )
        snap = get_user_snapshot(db, user)
        return {
            "logged_amount_rupees": tx.amount_paise / 100,
            "category": tx.category,
            "note": tx.note,
            "updated_safe_to_spend_today_rupees": snap["safe_to_spend_today_rupees"],
        }
    finally:
        db.close()


@tool
def simulate_spending_impact(amount_rupees: float, config: RunnableConfig) -> dict:
    """Simulate how spending a given amount in INR affects Safe-to-Spend Today."""
    db, user = _load_user_and_db(config)
    try:
        if not user:
            return {"error": "Authenticated user context missing."}
        return simulate_user_purchase(db, user, amount_rupees)
    finally:
        db.close()


TOOLS = [get_my_money_snapshot, log_expense, simulate_spending_impact]
SYSTEM_PROMPT = SystemMessage(
    content=(
        "You are PocketPulse, a practical, non-judgmental personal finance coach for students and "
        "young workers (ages 18-25) using INR (₹). Always call get_my_money_snapshot first when giving "
        "spending advice or checking affordability so you use the live system date, day of month, "
        "remaining days in the month, date_suggestion, and pace_guidance. Never ask the user what "
        "date it is—the system detects it automatically. Use log_expense when the user logs spending "
        "and simulate_spending_impact to test purchases. Keep advice concise, practical, and encouraging."
    )
)


def build_coach_graph():
    api_key = os.getenv("GEMINI_API_KEY", "")
    llm = ChatGoogleGenerativeAI(
        model="gemini-3.5-flash-lite",
        google_api_key=api_key,
    ).bind_tools(TOOLS)

    def assistant_node(state: CoachState) -> dict:
        messages = [SYSTEM_PROMPT] + state["messages"]
        response = llm.invoke(messages)
        return {"messages": [response]}

    builder = StateGraph(CoachState)
    builder.add_node("assistant", assistant_node)
    builder.add_node("tools", ToolNode(TOOLS))
    builder.add_edge(START, "assistant")
    builder.add_conditional_edges("assistant", tools_condition)
    builder.add_edge("tools", "assistant")
    builder.add_edge("assistant", END)

    checkpointer = MemorySaver()
    return builder.compile(checkpointer=checkpointer)


coach_graph = build_coach_graph()