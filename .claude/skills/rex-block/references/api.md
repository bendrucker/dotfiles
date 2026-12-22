# Rex Block API

Rex hasn't documented block types, so each entry here was confirmed by a run on Rex 1.1.0-preview.2 (API revision 64). Mark an entry with the version that confirmed it when a later preview changes it. Calling methods is documented: https://www.superlogical.com/rex/docs/reference/cli#rex-block-call-method-args.

## Block Type

- `rex.block_type{ name = "<creator>.<flavor>", title = "..." }` returns the type table.
- `function T:create()` gets only `self`. Options from `rex block new FLAVOR '<json>'` or a layout's `options` arrive as `self.options`.
- `self` holds `id`, `state`, `cache`, and `options`.
- `function T:draw(frame)` redraws after state changes. A block draws only once it has a size.
- `T.keys.<name>` or `T.keys["<name>"]` handles a key, named like `j`, `enter`, `escape`, `tab`, `shift+tab`, `down`, `?`, or `/`.
- `T.methods.<name> = { title?, description, args = { key = "string?" }, run = function(self, args, caller) }`. Rex builds the JSON schema from `args` and refuses extra properties. `caller` holds `client_id` and `principal`. A method with a `title` also shows as an action. A raised error comes back as code `internal` whatever its message.
- `self:every(seconds, fn)` returns a timer with `:stop()`. `self:input{ title = ... }` asks for text and returns nil on cancel. `self:close()` closes the block.
- `rex.block(id):size{}` returns `columns`, `rows`, and `owner`, the client that shows the block.

## Drawing

- `frame.width` and `frame.height`. `frame:cut_top(n)` and `frame:cut_bottom(n)` each return the cut region and the rest.
- `region:print(col, row, ...)` and `region:print_right(row, ...)` take strings and styled text.
- `region:list{ columns = { widths }, items = { { cells } }, selected = i, selected_style = style }`.
- `rex.tui.style{ fg, bg, bold, dim, reverse, link = url }` returns a function that styles a string.
- `rex.text.width(s)`, `rex.text.truncate(s, cells)`, and `rex.text.pad(s, cells)` measure in terminal cells.

## Runtime

- Lua 5.1: no `//`, and `table.unpack` falls back to `unpack`.
- `rex.exec` in a block callback holds up its keys. Neither `rex.exec` nor an API call works inside `pcall`.
- The plugin process sees its file relative to the config root, so pass paths through `rex.plugin{ env = ... }`.

## Openers

- `rex.set("open.handlers.<mime>", "<flavor>")` picks the block that opens a file type. Set to a Lua block or its creator, it doesn't change what Enter in `com.superlogical.fs.browser` opens.
- `com.superlogical.fs.browser` offers `selected` (items with `kind`, `name`, `path`, `mime`, and `size`), `drag`, `drop`, `upload_begin`, and `download_begin`.
