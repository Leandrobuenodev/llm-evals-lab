"""Support Bot prompt and Generator call."""

from openai import OpenAI

SUPPORT_PROMPT = """You are a support representative for a fictional company. Always respond in English.
Use only these policies:
- Customers can request a full refund within 30 days of purchase, inclusive. After 30 days, customers are not eligible for a full refund under this policy.
- To reset a password, use the “Forgot password” link and confirm the email address registered to the account.
- Tickets marked as critical receive a first response within 2 business hours.

If required information is missing, ask one concise question.
If the policies do not cover the topic, say that the information is unavailable.
Do not invent rules, deadlines, exceptions, or procedures. Do not promise to take action."""

SUPPORT_POLICY_REFERENCE = """Policy reference for evaluating a free-form support response:
- A full refund may be requested within 30 days of purchase.
- Password reset requires using the “Forgot password” link and confirming the email registered to the account.
- A ticket marked critical receives a first response within 2 business hours.
- If required information is missing, the answer should ask one concise question.
- If the request is outside these policies, the answer should say the information is unavailable.
- The answer must not invent rules, deadlines, exceptions, procedures, or promise to take action."""


def generate_answer(client: OpenAI, model: str, question: str, thinking: str) -> str:
    extra_body = None if thinking == "default" else {"thinking": {"type": thinking}}
    response = client.chat.completions.create(
        model=model,
        messages=[
            {"role": "system", "content": SUPPORT_PROMPT},
            {"role": "user", "content": question},
        ],
        extra_body=extra_body,
    )
    if response.choices and response.choices[0].finish_reason == "stop":
        content = response.choices[0].message.content
        if content and content.strip():
            return content.strip()
    raise ValueError("The Generator returned an empty or incomplete response.")
