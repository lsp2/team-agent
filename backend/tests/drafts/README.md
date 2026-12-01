# Draft backend tests

These tests preserve planned coverage that is not wired to the current application yet. Pytest does not collect this directory by default.

- knowledge_draft.py expects app.knowledge routers and delivery logic. Connect it after that module and its authorization/storage integration are implemented.
- identity_governance_draft.py describes tenant-scoped role, user, account, approval, audit, and active-session revocation flows. Connect it after the governance endpoints are mounted and their application contracts are settled.

Run manually only after integration with pytest backend/tests/drafts/<file>. These drafts are not evidence that the corresponding feature is complete.
