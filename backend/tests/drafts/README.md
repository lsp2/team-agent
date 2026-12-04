# Draft backend tests

This directory contains historical API sketches for knowledge and governance. Pytest does not collect them by default. Use the active `backend/tests/test_*.py` suite for current coverage.

- knowledge_draft.py records proposed knowledge routes and delivery cases. Compare it with the mounted routes and current adapter behavior before reuse.
- identity_governance_draft.py describes tenant-scoped role, user, account, approval, audit, and active-session revocation flows. Compare it with the mounted governance endpoints and active identity tests before reuse.

Run manually only after integration with pytest backend/tests/drafts/<file>. These drafts are not evidence that the corresponding feature is complete.
