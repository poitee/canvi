# Whiteboard

Use a whiteboard for a brainstorm, a retro, a flowchart or an architecture
sketch. Every shape is one document in the `shapes` collection. Use `canvi doc`
to draw and edit live alongside other people. Keep existing IDs so arrows
and annotations stay attached.

```json
{"overview": {"kind": "frame", "x": -30, "y": -60, "w": 560, "h": 180, "text": "Request path"},
 "api":    {"kind": "box",  "x": 0,   "y": 0,   "w": 180, "text": "API"},
 "db":     {"kind": "box",  "x": 320, "y": 0,   "w": 180, "text": "Database"},
 "a1":     {"kind": "arrow", "from": "api", "to": "db", "text": "reads"},
 "risk":   {"kind": "note", "x": 320, "y": 160, "w": 180, "text": "Single writer today", "fill": "pink"},
 "title":  {"kind": "text", "x": 0,   "y": 160, "w": 250, "text": "Follow up"},
 "mark":   {"kind": "stroke", "x": 0, "y": 200, "w": 100, "h": 6, "fill": "yellow", "points": [[0,5],[48,0],[100,6]]}}
```

```
canvi new whiteboard --title "Request path"
canvi doc load ID shapes shapes.json
canvi summary ID
canvi changes ID --since CURSOR
```

- For an outline, read `shape`, `bounds` (x, y, width, height in board pixels),
  `excerpt` (text or label), arrow endpoints and stroke `pointCount`. A zero
  dimension means unspecified. Follow the cursor for the next page or changes.
  Read the full points only when needed with `canvi doc get ID shapes/mark`.
- Use `note` for a sticky, `box` for a diagram node and `text` for a heading.
  Omit `h` to fit the text. Leave at least 80 px between connected shapes.
  Set `fill` to yellow, blue, green, pink, gray or white for notes, boxes or ink.
- Give arrows the short IDs of their endpoints in `from` and `to`. Set
  `text` for a label. People can select an arrow or frame and press Label.
- A frame groups by geometry. Dragging it moves fully enclosed notes, boxes,
  text and strokes. Resizing or deleting the frame leaves them in place.
  Document writes move only the named shape. To move a group via the CLI,
  update each member separately and check for conflicts.
- A stroke has 1–256 finite [x, y] pairs relative to its top left, with each
  coordinate between -1000000 and 1000000. Use positive `w` and `h` covering
  the ink. Keep the entire document within 12 KiB. Eraser removes whole strokes.
- Check the current revision before editing. For revision 1, use
  `canvi doc update ID shapes/api '{"text":"Gateway"}' --if 1`. On a conflict,
  reread the object first. When deleting a shape, remove its arrows too.
  Anyone with the `interact` role can edit. Share that way when asked with
  `canvi share ID --grant login=interact`.
