# Repository guidance

- Before designing a change, identify the user’s intended outcome and how the operation fits into their workflow. Preserve the distinctions the user relies on. Resolve material ambiguities before designing the interaction.

- Update the top [未发布] section of CHANGELOG.md for every project change. Keep entries concise and record the actual change and verification scope; preserve released version sections.
- Do not commit .reference/, local secrets, generated artifacts, or large built binaries.
- **Highest-priority UI requirement:** Use official shadcn/ui components and their default visual styles. Use official shadcn AI Elements for agent and chat UI. Reuse verified registry source already in the project or install the component from the official registry.
- Compose official components and use their supported props for variant and size. Preserve default spacing, radius, border, shadow, background and interaction states. Custom component styling, replacement primitives, and styling workarounds require an explicit user request and must stay within its scope. Tailwind layout utilities belong on the surrounding business layout. Keep assets local and preserve Chrome 109 compatibility.
- Keep scroll boundaries minimal. Wrap only the overflowing content or list container in Scroll Area. Keep navigation, tab controls, headings and action bars outside. For scrollable forms and focusable lists, reserve space for focus rings inside the Scroll Area viewport. Use `viewportClassName="p-1.5"` as the default and check that keyboard focus remains visible along all edges.

- Represent empty business lists, task queues, and content panels using the official shadcn Empty component with a relevant icon and accessible label. Prefer compact icon-only empty states in small panels; add visible text only when it helps users understand the state or take action.
