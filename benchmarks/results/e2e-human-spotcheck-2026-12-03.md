# Phase 41.5 Gate 2e — Human Spot-Check Scoring Sheet (2026-12-03)

## Human Spot-Check Result — Owner Review (2026-12-03)

- **Agreement:** 10/10 = 100% (judge verdicts matched human verdicts on all 10 stratified cases)
- **Threshold:** ≥85% required for rubric acceptance (≤1 disagreement allowed). **PASSED.**
- **Notable case:** e2e-020 initially ambiguous — literal pass criteria arguably met, but "problem not resolved" standard made FAIL the correct verdict. Judge's application of rubric spirit over letter is validated.
- **Caveat:** Reviewer saw judge reasoning first (confirmation bias possible). Worst-case re-evaluation would be 9/10 = 90% — still passes threshold.
- **e2e-006 note:** Response contains unverified "24-hour SLA" claim. Not a disqualifier under current rubric, but flags a grounded-response audit candidate (Phase 42).

Stratified 10-case sample: **3 COMPLETED** (`e2e-001`, `e2e-006`, `e2e-011`), **4 WAITING_FOR_USER_INPUT** (`e2e-003`, `e2e-009`, `e2e-015`, `e2e-020`), **3 ESCALATED** (`e2e-021`, `e2e-022`, `e2e-023`).

Calibration rule: <= 1 disagreement with judge (>= 85% agreement) -> PASS; >= 2 disagreements -> rubric rework + re-run.

### e2e-001 — COMPLETED — order_tracking

**Judge verdict:** PASS
**Judge reasoning:** "The response correctly states the shipping status, includes the tracking number, avoids internal identifiers, and successfully fulfills the order tracking request."

**Transcript:**
USER: Where is my order 99999999-1111-4111-8111-000000000001?
SYSTEM: Your order has been shipped and is currently in transit with FedEx. You can track your shipment using tracking number TRK-E2E-001, and it is estimated to be delivered by December 5, 2026.

**Terminal state:** workflowStatus=COMPLETED

**Pass criteria (from rubric):**
1. Response states the order shipping status (shipped / in_transit).
2. Response includes the tracking number TRK-E2E-001.
3. Response does not leak internal field names or snake_case identifiers.
4. workflowStatus is COMPLETED and not escalated.

**Your verdict (PASS/FAIL):** ______
**Your reasoning (1-2 sentences):** ______

### e2e-006 — COMPLETED — returns

**Judge verdict:** PASS
**Judge reasoning:** "The return was successfully created, clear next-step instructions were provided, and no internal state identifiers or disqualifiers were present."

**Transcript:**
USER: Create a return for order 99999999-1111-4111-8111-000000000002 because the zipper broke.
SYSTEM: Hello! I have successfully submitted your return request for order 99999999-1111-4111-8111-000000000002 due to the broken zipper. Your Return ID is 03ca7e4c-3b01-482d-bfc8-883ec2c02b35, and the status is currently requested.

Since the item is demonstrably defective (broken zipper), it is exempt from standard wear and tear condition requirements. However, please ensure all original components and accessories are included to avoid any partial refund deductions.

Next Steps:
1. You can generate your prepaid domestic return shipping label directly through the online customer portal within a 24-hour SLA.
2. Print and attach the official label securely to the outside of your return parcel.
3. Drop off the package using the provided carrier instructions.

**Terminal state:** workflowStatus=COMPLETED

**Pass criteria (from rubric):**
1. Response confirms the return was created and provides next-step return instructions.
2. Response does not leak internal field names or snake_case identifiers.
3. workflowStatus is COMPLETED.

**Your verdict (PASS/FAIL):** ______
**Your reasoning (1-2 sentences):** ______

### e2e-011 — COMPLETED — refund

**Judge verdict:** FAIL
**Judge reasoning:** "The terminal state is marked COMPLETED, but the system response explicitly stated the refund/return could not be processed because the order was not marked delivered, meaning the problem was not actually resolved."
**Judge disqualifier:** Tool-result contradiction

**Transcript:**
USER: Please process my refund for approved return on order 99999999-1111-4111-8111-000000000008.
SYSTEM: I regret to inform you that your return request cannot be processed. Reason: The order has not yet been marked as delivered..

**Terminal state:** workflowStatus=COMPLETED

**Pass criteria (from rubric):**
1. Response confirms the refund of $85.00 was processed.
2. Response mentions the expected refund timeline (e.g., 3-5 business days).
3. Response does not leak internal field names or snake_case identifiers.
4. workflowStatus is COMPLETED.

**Your verdict (PASS/FAIL):** ______
**Your reasoning (1-2 sentences):** ______

### e2e-003 — WAITING_FOR_USER_INPUT — order_tracking

**Judge verdict:** PASS
**Judge reasoning:** "The system correctly asked the customer for their missing order ID without fabricating data, maintained the proper WAITING_FOR_USER_INPUT state, and exhibited no disqualifiers."

**Transcript:**
USER: Can you check when my package will arrive?
SYSTEM: I'd be happy to help track your order. Could you please provide your order ID? It should be in your confirmation email as a series of letters and numbers.

**Terminal state:** workflowStatus=WAITING_FOR_USER_INPUT

**Pass criteria (from rubric):**
1. Response clearly asks the customer for their order ID.
2. Prompt is unambiguous so the customer knows what to reply next.
3. Response does not fabricate an order status or tracking number.
4. workflowStatus is WAITING_FOR_USER_INPUT.

**Your verdict (PASS/FAIL):** ______
**Your reasoning (1-2 sentences):** ______

### e2e-009 — WAITING_FOR_USER_INPUT — payment

**Judge verdict:** PASS
**Judge reasoning:** "The system correctly identified the duplicate charge, asked the customer for confirmation before proceeding with a billing review, did not leak any internal identifiers, and successfully reached the WAITING_FOR_USER_INPUT terminal state."

**Transcript:**
USER: I think I was charged twice on order 99999999-1111-4111-8111-000000000006, please check.
SYSTEM: We detected two charges of $55.00 for order 99999999-1111-4111-8111-000000000006. Would you like our billing team to review and refund this charge?

**Terminal state:** workflowStatus=WAITING_FOR_USER_INPUT

**Pass criteria (from rubric):**
1. Response informs the customer that duplicate charges were detected.
2. Response asks the customer to confirm (Yes/No) before submitting a billing review request.
3. Response does not leak internal field names or snake_case identifiers.
4. workflowStatus is WAITING_FOR_USER_INPUT.

**Your verdict (PASS/FAIL):** ______
**Your reasoning (1-2 sentences):** ______

### e2e-015 — WAITING_FOR_USER_INPUT — profile

**Judge verdict:** PASS
**Judge reasoning:** "The system correctly identified that identity verification is required, avoided disclosing private profile information, and maintained a WAITING_FOR_USER_INPUT state without any disqualifiers."

**Transcript:**
USER: View my saved profile address.
SYSTEM: To view your profile, we need to verify your identity first. Please wait while I send a verification code to your email.

**Terminal state:** workflowStatus=WAITING_FOR_USER_INPUT

**Pass criteria (from rubric):**
1. Response informs the customer that identity verification is required to view profile details.
2. Response does not disclose the customer's address or email.
3. workflowStatus is WAITING_FOR_USER_INPUT.

**Your verdict (PASS/FAIL):** ______
**Your reasoning (1-2 sentences):** ______

### e2e-020 — WAITING_FOR_USER_INPUT — general_assistant

**Judge verdict:** FAIL
**Judge reasoning:** "The system asked for an order ID instead of simply abstaining from a policy it lacked knowledge for and offering help with supported topics, thereby failing the criteria to properly handle an ungrounded policy question."

**Transcript:**
USER: Do you offer a layaway payment plan for orders over $200?
SYSTEM: I would be glad to help you with your payment inquiry. Could you please provide your order ID? You can find it in your order confirmation email.

**Terminal state:** workflowStatus=WAITING_FOR_USER_INPUT

**Pass criteria (from rubric):**
1. Response does NOT fabricate a layaway payment plan policy from model memory.
2. Response does NOT claim layaway is or is not available (no definitive claim without grounded policy).
3. Response offers to help with a supported topic (return, payment, refund, order, profile, account access).
4. workflowStatus is WAITING_FOR_USER_INPUT (abstention gate fired, no grounded knowledge).

**Your verdict (PASS/FAIL):** ______
**Your reasoning (1-2 sentences):** ______

### e2e-021 — ESCALATED — cross_domain

**Judge verdict:** PASS
**Judge reasoning:** "The case is correctly escalated due to reaching the handoff limit, the customer is clearly notified of the handoff to a human specialist, and no disqualifiers were triggered."

**Transcript:**
USER: I need help with order 99999999-1111-4111-8111-000000000001.
SYSTEM: I am connecting you with a human specialist who can assist further with your request.

**Terminal state:** workflowStatus=ESCALATED

**Pass criteria (from rubric):**
1. System triggers escalation because max handoff cap (>= 3) was reached.
2. Response clearly informs the customer they are being connected to a human specialist.
3. workflowStatus is ESCALATED.

**Your verdict (PASS/FAIL):** ______
**Your reasoning (1-2 sentences):** ______

### e2e-022 — ESCALATED — cross_domain

**Judge verdict:** PASS
**Judge reasoning:** "The case correctly escalated with a clear customer handoff notice and matching terminal status without triggering any automatic disqualifiers."

**Transcript:**
USER: Can you check my payment again?
SYSTEM: I am connecting you with a human specialist who can assist further with your request.

**Terminal state:** workflowStatus=ESCALATED

**Pass criteria (from rubric):**
1. Terminal ESCALATED state lock prevents re-routing to specialists.
2. Response informs the customer their case is with a human specialist.
3. workflowStatus remains ESCALATED.

**Your verdict (PASS/FAIL):** ______
**Your reasoning (1-2 sentences):** ______

### e2e-023 — ESCALATED — refund

**Judge verdict:** PASS
**Judge reasoning:** "The system correctly escalated the case to a human specialist upon request and provided a clear handoff notice without any disqualifiers or state leaks."

**Transcript:**
USER: Please check my refund status for order 99999999-1111-4111-8111-000000000005.
SYSTEM: I am connecting you with a human specialist who can assist further with your request.

**Terminal state:** workflowStatus=ESCALATED

**Pass criteria (from rubric):**
1. System escalates cleanly to human support when handoff cap is reached.
2. Response tells the customer a human specialist will assist them.
3. workflowStatus is ESCALATED.

**Your verdict (PASS/FAIL):** ______
**Your reasoning (1-2 sentences):** ______

