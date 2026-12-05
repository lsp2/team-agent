# Repository guidance

- Update the top [未发布] section of CHANGELOG.md for every project change. Keep entries concise and record the actual change and verification scope; preserve released version sections.
- Do not commit .reference/, local secrets, generated artifacts, or large built binaries.
- Use official shadcn/ui components wherever the registry provides a matching component. Reuse installed source or install from the official registry. Hand-written replacements for available components are prohibited. For agent and chat UI, use matching official AI Elements. Business code composes components and binds data. Keep assets local and preserve Chrome 109 compatibility.
- Menus of the same kind use the same shadcn primitives and defaults. Keep corner radii, borders, shadows, spacing, and content-driven width in the shared components.
- Keep scroll boundaries minimal. Wrap only the overflowing content or list container in Scroll Area. Keep navigation, tab controls, headings and action bars outside. For scrollable forms and focusable lists, reserve space for focus rings inside the Scroll Area viewport. Use `viewportClassName="p-1.5"` as the default and check that keyboard focus remains visible along all edges.
