# Repository guidance

- Update the top [未发布] section of CHANGELOG.md for every project change. Keep entries concise and record the actual change and verification scope; preserve released version sections.
- Do not commit .reference/, local secrets, generated artifacts, or large built binaries.
- For every UI change, first reuse the matching shadcn/ui component from the repo or official registry. For agent and chat UI, check the official AI Elements registry first. Preserve Chrome 109 and local assets. Document any custom component or styling fallback with the reason.
