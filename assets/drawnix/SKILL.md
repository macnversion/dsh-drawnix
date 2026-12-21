---
name: drawnix
description: Author Drawnix whiteboards in DSH with the drawnix_board tool. Load before writing a board — when to pick a Markdown mind map vs a Mermaid diagram vs native JSON, copy-paste formats with examples, how to read and extend an existing board without clobbering the user's edits, and how the user sees the result live in the right sidebar.
---

# Drawnix whiteboards

Boards are files under `<workspace>/.dsh/drawnix/<id>.drawnix`. The user sees the open board in the DSH right sidebar, and every write you make appears there instantly. Treat the board as a shared surface the user is looking at, not a private scratchpad.

## Pick the format

- **`markdown`** → mind map. The default for plans, notes, breakdowns, outlines, decisions. One `#` root; `##` and `-` nesting become branches.
- **`mermaid`** → flowchart (`flowchart LR|TD|RL|BT`), sequence (`sequenceDiagram`), or class (`classDiagram`) diagram. Use it when the point is *flow or relationship*, not hierarchy. Other Mermaid types are inserted as a rendered image.
- **`drawnix`** → native JSON. Only for pixel-level control (positions, colors, shapes) or to edit an existing board's elements. Read with `detail: "full"` first, change only what you need, write it back.

## Examples

Markdown mind map:

```json
{"action":"write","board":"roadmap","name":"Roadmap","format":"markdown",
 "content":"# Roadmap\n\n## Research\n- Users\n- Competitors\n\n## Build\n- Plugin\n- Tests"}
```

Mermaid flowchart:

```json
{"action":"write","board":"flow","format":"mermaid",
 "content":"flowchart TD\n  A[Start] --> B{Pass?}\n  B -->|yes| C[Ship]\n  B -->|no| D[Fix]"}
```

Read a board to discuss or extend it:

```json
{"action":"read","board":"main"}
```

`summary` returns labels, element kinds, connections and a mind-map outline — usually enough to understand or talk about a board. `full` adds `data.elements`, which you must have before a `drawnix`-format write.

## Rules that keep the user's board intact

- `write` **replaces the whole board**. Before touching a board you did not create, `read` it and keep what is there unless the user asked you to replace it.
- New topic → new `board` id. Do not pile unrelated content onto `main`.
- `delete` removes the file. Only when the user asks.
- Mermaid labels: keep them short (2–5 words) — long CJK labels wrap. Quote labels with special characters: `A["Review & merge"]`.
- Markdown: one root heading; avoid nesting deeper than 3 levels, mind maps get unreadable past that.
- Mind maps and Mermaid diagrams stay fully editable by the user. Tell them they can drag, restyle and extend the result in the sidebar.
