# Repository guidance

- Before designing a change, identify the user’s intended outcome and how the operation fits into their workflow. Preserve the distinctions the user relies on. Resolve material ambiguities before designing the interaction.

- Update the top [未发布] section of CHANGELOG.md for every project change. Keep entries concise and record the actual change and verification scope; preserve released version sections.
- Do not commit .reference/, local secrets, generated artifacts, or large built binaries.
- **UI source of truth:** Read [docs/ui-standard.md](docs/ui-standard.md) before any frontend work, including theme changes, registry updates and reviews. Check its override scope and page exceptions against the current components. Keep the standard in the same commit as each design change. Use the repository’s 蜂巢 edition of shadcn/ui and AI Elements. Its documented visual changes supersede upstream defaults and older shadcn-admin examples. Never overwrite local components with registry styles. Diff upstream updates and preserve the documented tokens, variants, accessibility, and interactions.
- Use shared components and supported size/variant props. For missing primitives start from official shadcn sources. Document intentional visual changes in docs/ui-standard.md before implementation, update shared components rather than patching individual pages, and retain upstream defaults outside the approved scope. Keep assets local and preserve Chrome 109 compatibility.
- Keep scroll boundaries minimal. Wrap only the overflowing content or list container in Scroll Area. Keep navigation, tab controls, headings and action bars outside. For scrollable forms and focusable lists, reserve space for focus rings inside the Scroll Area viewport. Use `viewportClassName="p-1.5"` as the default and check that keyboard focus remains visible along all edges.

- Represent empty business lists, task queues, and content panels using the official shadcn Empty component with a relevant icon and accessible label. Prefer compact icon-only empty states in small panels; add visible text only when it helps users understand the state or take action.
