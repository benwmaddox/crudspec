[← the language guide](../LANGUAGE.md)

## Views, screens and the UI

### Views

```
view room_messages(room: Room, before: Message?, after: Message?) {
  updates live
  require member(actor, room) else not_found
  rows Message where .room == room and (before == none or .created < before.created) and (after == none or .created > after.created)
  order by created
  page 40 last unless after != none
}
view unfurl_link(link: Url) { value call opengraph(link) }
```

- **A view returns rows in an order** (`rows … order by … [desc] [limit n]`), or a single value (`value e`).
- **Windows:** `page n last` keeps the newest `n`, and `page n first` the oldest. `unless c` switches between them, and `page n around x` gives the rows on both sides of one. (`page n` alone pages the rows, below.)
- **Paging:** `page n` with no window (and no `limit`) gives one page of `n` rows at a time, in the view's order. A screen's `<List>` of it shows a page, then a "Next" link to the next one and, past the first, one back to the start (a `<nav>` with the theme's `pager` class, or `pager`). Where a page starts is a cursor, the order's values on the row before it, kept in the address (`?after.<view>=…`); SQLite reads only the page, through an index in that order (the cost check asks for one), never the rows before it. Each page is cached on its own. Agents send `cursor` and get `next` (below). The order must be one SQLite runs on the row's own fields, each always set: a row with none in its order would be on no page (`PAGE_ORDER`; store the order on the row: a category's rows can keep the page's key). A paged view can't `updates live` yet (`PAGE_LIVE`).
- **Sorting by a column:** `sortable title, priority` lets a list sort by those fields either way, chosen by a parameter the view declares, `sort: Text?`: `"title"` is A to Z, `"-title"` Z to A, and anything else (none) is the view's own `order by`. Each order is a statement SQLite runs, so a paged view pages in it, and its "Next" link keeps the sort. A column's heading links to `toggle_sort(sort, "title")`, which is `"title"`, or `"-title"` when the list is sorted by it already: `<Link to={home(q, toggle_sort(sort, "title"))}><span>Title</span></Link>`, with the screen taking `sort: Text?` too. A sorted field must be the rows' own (not rich text, a file or JSON), and, on a paged view, always set (`SORTABLE`, `PAGE_ORDER`).
- **Languages:** `app { languages ["en", "es"] }` serves the app in its first language at its own addresses and in each other under `/<lang>/` (`/es/notes`), with `<html lang>` saying which. The text a person reads comes from `translations "es" { "Sign in": "Iniciar sesión", "You have {n} notes.": "Notas: {n}." }` (in any of the app's files, `es.crud` say), keyed by the text as the spec writes it:
  - **what's translated** is literal text in places people read it: an element's text (a template with `{…}`, whose values go where the translation puts them), `<Title>` and `<Description>`, the attributes `label`, `placeholder`, `title`, `alt`, `aria-label`, `text` and `confirm`, and an `<On …>`'s `flash`. Other strings (a class, `sort == "title"`, an address) aren't. The runtime's own words are translated by the same blocks: the pager's `"Next"` and `"Back to the start"`, a `<Time>`'s day and month names (`"Mon"`, `"Jan"`, `"AM"`), `<History>`'s phrases, and `bot_check`'s hidden field;
  - **links stay in the language:** every link to a screen, a form's return, a redirect, the pager and a sort link carry `/es/`. Each language's page is its own address, so the page cache, the fragment cache and a CDN keep each apart;
  - **text with no translation shows as written**; `check` says how many each language lacks (`TRANSLATION_MISSING`), which translations no page shows (`TRANSLATION_UNUSED`), a translation that drops or adds a `{…}` (`TRANSLATION_PLACEHOLDERS`), and a block or code the app's languages don't have (`TRANSLATIONS_LANGUAGE`, `LANGUAGES`). `node lang/cli.ts translations <spec> es` prints what's missing as a block to fill in;
  - **not yet:** mail (it goes out in the spec's language), messages to agents, a date's or number's order and format (a date is `Mon Jan 02 2006` with the names translated), and plurals. The generated `/_admin` stays in the spec's language. An app of one language is compiled as if it said none.
- **`updates live`** keeps the rows current on every page showing them. The runtime sends what changed, and read permissions apply to every update. Only a screen that shows one (itself, its layout or a component it uses), a `<Channel>` or a `<Signal>` keeps a connection open for changes; any other page is sent once and holds nothing open, so a page people only read costs the server nothing after it is sent.
- Views are what screens list, the API returns and agents read.
- **Filter and order in the view, not the list.** Agents call views, never screens, so a `<List>` that keeps or orders rows itself (`where={…}`, `order={…}`, `desc`, or `of={Entity where …}`) shows people rows agents can't get. With an agent identity, `check` warns (`UI_ROWS_SCREEN_ONLY`): give the view a parameter (`view todos(show: Filter?)`, listed as `of={todos(show)}`), or declare another view.

### Screens, layouts, components

```
layout app {
  <nav><Slot name=nav /></nav>
  <main><Slot name=main /></main>
  <Flash />
}
screen room_screen(room: Room) {
  route "/rooms/:room"
  layout app
  require member(actor, room) else go home flash "Room not found or inaccessible"
  <Title>{display_name(room, actor)}</Title>
  <Fill name=nav><h1>{display_name(room, actor)}</h1> <Link to={edit_room(room)} icon="menu" label="Settings" /></Fill>
  <Fill name=main>
    <List of={room_messages(room)} as=m><MessageItem m={m} /></List>
    <Form action={post_message(room)}>
      <Field name=body kind=richtext />
      <Submit icon="arrow-up" label="Send" />
      <On ok stay />
    </Form>
  </Fill>
}
component MessageItem(m: Message) { <div><Avatar>{m.creator}</Avatar> <span>{plain(m.body)}</span></div> }
```

- **A screen's settings** come first, a line each: `route "/rooms/:room"` (an address always starts with a slash; a last part written `:name*` takes the rest of the address, slashes included, as a subpage's title does in `route "/w/:wiki/p/:title*"`, and a link to it keeps them), `layout L`, `require public` (signed-out visitors may open it; the default is `require signed_in`) and `remember name` (a cookie keeping its last parameters). Its `require … else go <screen> [flash "…"]` (or `else <outcome>`) checks run before it renders. An address whose part names a row that isn't there (`/rooms/999`, `/rooms/abc`, for a required row parameter) is not found (404), before those checks. It fills the page's places with `<Fill name=main>`, `<Fill name=nav>`, `<Fill name=footer>` and `<Fill name=sidebar>`, the same `<Fill>` a component's user writes; the layout names them with `<Slot name=…>` inside plain `<nav>`, `<main>`, `<footer>` and `<aside>`.
- **Elements** are `<Name attrs>content</Name>` or `<Name attrs />`. A built-in element or a component takes a fixed set of attributes, and an unknown one is an error. Attributes are:
  - `name="text"` or `name={expression}`;
  - a bare name, for the attributes that name something (`name=body`, `kind=richtext`, `as=m`);
  - a flag on its own (`required`, `desc`).
- **Plain HTML:** headings, sections, rows of things and the like are plain HTML with a class (`<h1>`, `<section>`, `<div class="row">`): the built-ins are only what HTML cannot do (forms and fields that run an action, links to screens, lists of rows, times, images, icons, avatars). A lowercase tag is HTML, as written; `{value}` among its content shows as text, a row as its `show` label, an enum value as its label: `<p class="note">Hello {u.name}!</p>`, `<input type="checkbox" name="pinned">`, `<br>`. A tag with a dash is a web component, passed through the same way (`<my-chart data-points={…}>`; the app's assets define it). Built-in elements and components start with a capital. The elements and attributes HTML has are in `lang/std/html.crud`; a tag or attribute that isn't one is an error, with the one meant (`UI_HTML_UNKNOWN`, `UI_HTML_ATTR_UNKNOWN`), and `data-…` and `aria-…` attributes are always fine. An attribute is `"text"`, `{value}` or bare: a Bool value shows a bare attribute when true, none leaves the attribute out, and an address in `href`, `src` and the like keeps to relative, http(s), mailto and tel (anything else becomes `#`). What could run script is refused: `<script>`, `on…` attributes, `srcdoc`, `javascript:` addresses (`UI_HTML_SCRIPT`, `UI_HTML_HANDLER`, `UI_HTML_URL`); so are `<style>` and a `style` that varies (use the theme's stylesheets and `class`). Inside a `<Form>`, a control's `name` is one of the action's parameters and fills it; a plain `<form>` can't run an action (`UI_HTML_FORM`).
- **A box per row:** inside a `<Form>`, `<input type="checkbox" name="picked[]" value={text(r.id)}>` in a `<List>` gives the action's `picked: set of E` the rows whose boxes are checked (`[]` is only for a set parameter).
- **Content** is text as it shows, `{expression}` (its value, as text) and elements: `<section>Signed in as {actor.name}</section>`. A run of only spaces and line breaks is nothing, so the layout of the source doesn't show; a space between two elements is written `{" "}`. In other text, line breaks and the spaces around them show as one space, and `//` at the start of a line or after a space starts a comment. Write `{"{"}`, `{"}"}` and `{"<"}` for those characters. Text elements hold only text: `<h1>{room.name}</h1>`, `<span>{left} items left</span>`. Elements whose value isn't text take it in braces: `<Avatar>{m.creator}</Avatar>`, `<Time as={date}>{m.created}</Time>`.
- **Code goes in braces** among the content, and its blocks are content again: `{if c { … } else if d { … } else { … }}`, `{let x = e}` (for the rest of the content), `{for each x in list { … }}`, and `{match e { a { … } b, c { … } none { … } }}`. In a block, text is written as it shows: `{if done { Done } else { <strong>Open</strong> }}`; a quoted string would show its quotes (`UI_TEXT_QUOTED`), and code without its braces shows as text (`UI_TEXT_CODE`). A `match` has an arm for every value of the enum (and `none` when it's optional) and no else, so a value added later is an error until every match handles it (`MATCH_MISSING`). An element's `if={…}` attribute shows or hides that element alone.
- **Links and actions:**
  - `<Link to={screen(args)}>` and `<Link href={url}>`;
  - `<Button action={act(args)} confirm="…">` and `<Form action={act(args)}>` with `<Field>`s and `<Submit>`;
  - `url_of(screen(args))` for an absolute address.

  The arguments a call gives come first. A form's fields fill the action's other parameters by name, and are typed from them: `text`, `email`, `password`, `richtext`, `file`, `textarea`, `number`, `url`, `code`, `hidden`, `checkbox` (a Bool), `choice` (an enum or Bool), `select` (one row, from `from={list}`), `users` (a set), `datetime`, `date` (in the person's time zone) and `time` (a time of day, as text). `select` and `users` offer only rows the person may read.

  **Fields follow HTML's defaults.** A field is a `<label>` holding its label text, then its control: `<label><span>Title</span><input type="text" name="title"></label>` (a checkbox comes before its text). `label_hidden` keeps the label for screen readers only, for a field an icon or a placeholder names. A class or a placeholder is there only when the field or the theme gives one, and a textarea's height is HTML's unless it says `rows={n}`. A `checkbox` sends `false` when it isn't checked. To write a control yourself, put plain HTML in the `<Form>`: `<input type="range" name="volume" min="0" max="10">` fills the `volume` parameter.

  | Kind | HTML | The default screens use it for |
  | --- | --- | --- |
  | `text` | `<input type="text">` | Text, and other text types |
  | `email`, `url`, `password` | `<input type="email">` and so on (a password: `autocomplete="current-password"`) | Email, Url, Password |
  | `number` | `<input type="number" step="1">` | Int |
  | `checkbox` | `<input type="checkbox" value="true">`, after a hidden `false` | Bool |
  | `choice` | `<select>` of the values, by their labels (`—` first when optional) | an enum |
  | `select` | `<select>` of rows | a reference |
  | `users` | a list of checkboxes, or a people picker with `autocomplete={view}` | a set |
  | `datetime`, `date`, `time` | `<input type="datetime-local">`, `date`, `time` (in the person's time zone) | Time |
  | `textarea` | `<textarea>` | RichText |
  | `richtext` | an editor with @mentions and link previews | — |
  | `file` | `<input type="file">` (with its image, with `preview={…}`) | File |
  | `hidden`, `code` | `<input type="hidden">`, `<textarea>` | — |
- **Outcomes after a form or button:**
  - `<On ok go={screen(result)} />`, or `<On ok stay flash="Done." />`;
  - `<On invalid shake />`, `<On not_found go={…} />`, and `sign_in={result}` and `clear_form` on an `<On>`.

  An outcome with no `<On>` returns to the page with the outcome's text. A form's `<On>`s are inside it; a button's come right after it.
- **Components** are used by name, their parameters given as props in order: `<MessageItem m={m} />`. Built-in elements and components start with a capital (`<Link>`, `component MessageItem`); a component can't take a built-in's name. `upgrade-syntax` rewrites the lowercase tags of earlier specs.
- **Widgets:** `<Widget call={copy_button(text)} />` and the runtime's others:
  - `share_button`, `qr_link` (drawn on the server);
  - `lightbox`, `autocomplete`;
  - `push_permission(action)`, which subscribes the browser and calls the action with its endpoint and keys.

  For what a page does in the browser beyond these, use behaviors; for a script of your own, declare an element (both below).
- **Behaviors:** what a page does in the browser without a round trip, written as attributes that start with `cs:` (crudspec's, never the browser's: `cs:click={…}` beside HTML's `type="button"`). The runtime's script does them, and the values are worked out on the server as the page is drawn. They never change data (that's an action) and run no app code in the browser.
  - `cs:ref=name` names an element, on plain HTML or a `<Field>` (where it lands on the field's control). A behavior's target is `name` (the first element so named) or `last(name)` (the last one). A target that isn't a field means the first field inside it.
  - Triggers: `cs:click`, `cs:dblclick`, `key_enter`, `cs:key_escape` (and `cs:key_space`, `cs:key_tab`, `cs:key_backspace`, `cs:key_delete`, `cs:key_arrowup`, …), `cs:blur_unchanged` (focus leaves with the value as drawn), `cs:shown` (the element appears: as the page loads, or put there by a live update).
  - Actions, one or a list done in order: `go(url)`, `play(file)` (an asset's path, or an address), `prepend(target, text)`, `append(target, text)`, `focus(target)` (the caret at the end), `scroll_to(target)`.
  - A binding: `cs:hidden_while_in_view={target}` hides the element while its target is on screen.

  ```
  <button type="button" cs:click={[prepend(composer, quote), focus(composer)]}>Reply</button>
  <Field name=title kind=text cs:ref=edit cs:shown={focus(edit)} cs:key_escape={go(cancel)} cs:blur_unchanged={go(cancel)} />
  <button hidden cs:hidden_while_in_view={last(message)} cs:click={scroll_to(last(message))}>Newest</button>
  ```

  A behavior goes on plain HTML or on a field people type in. An unknown target is `BEHAVIOR_REF_UNKNOWN`, an unknown action or a script given as text is `BEHAVIOR_VALUE`, a misspelled behavior is `BEHAVIOR_UNKNOWN`, and one without its `cs:` is `BEHAVIOR_PREFIX` (`upgrade-syntax` adds it). Text from people goes into a field as text, never as markup, and an address is kept to relative, http(s), mailto and tel. Events are handled on the document, so elements a live update puts on the page behave at once.
- **Elements:** a script of your own is a web component, declared with its attributes: `element message-formatter() from "message-formatter.js"`, used as `<message-formatter />`. The script sits beside the spec and is compiled into the app, served at an address with its hash (cached for good), and loaded by every page as a module.
  - The attributes are the parameters, typed: Text, Url, Email, Int, Bool or an enum value (`ELEMENT_PARAM_TYPE`). An unknown one is `ELEMENT_ATTR_UNKNOWN`, and a required one missing is `ELEMENT_ATTR_MISSING`.
  - Keep in an element only what the browser must do: a page's look that depends on what's next to it on screen, say. The spec can't check the script, only how the spec uses it.
- **Markdown:** `<Markdown links="/pages/">{page.body}</Markdown>` shows text people wrote in Markdown (GitHub's: tables, task lists, strikethrough, bare links) as HTML. HTML in the text shows as nothing, and links and images keep to relative, http(s) and mailto addresses. `[[Name]]` and `[[Name|shown]]` link to the `links` address with the name appended (`/pages/Master%20Sword`), outside code blocks. `known` says which pages exist: a `[[link]]` to any other gets `class="new"`, for a page still to write. Give it a lookup, `known={page_exists(w, _)}` (a call with `_` for the name, giving a `Bool`), and it asks once for each name the text links to: the page reads only those, so a big wiki’s page doesn’t read every title, and the page cache drops it only when a page it links to comes or goes. A list of every name (`known={list}`) is refused (`MARKDOWN_KNOWN_LIST`): it reads them all at every render, and any change to any of them drops the page. `toc` puts a list of contents first when there are three or more headings; every heading gets an id from its text. An editor can show a preview as the page will: `POST /_markdown?links=…[&toc=1]` with the text as the body gives the same HTML (same origin only; nothing is stored). Two **lookups** let the text use other rows by name. Each is a call of a function or query of the spec with `_` for the name, which must be its last argument and is `Text`; a lookup that refuses or gives none counts as not found:
  - `include={page_text(w, _)}`: `{{Name}}` is the text the lookup gives, rendered in its place, so one piece (a navigation box, a cost table) is kept once and shown on many pages. `{{Name|coins=25|3}}` fills `{{{coins}}}` and `{{{1}}}` in it, and `{{{coins|10}}}` has a default. Snippets include snippets three deep. A loop, a name not found, or a text past its limits (50 different names, 500 snippets put in, 2 MB of their text) shows a `[[link]]` to the name instead, so no page can make the server build an endless one. `\{{Name}}` is written as it is. The editor's preview shows each as "(included here: Name)".
  - `files={image_url(w, _)}`: `[[File:Name.png]]` and `[[File:Name.png|caption|200px]]` are the image at the address the lookup gives, as a thumbnail (`?w=`, rounded up to 100, 200, 400, 800 or 1600; 800 when not said), linked to the whole image so a reader can open it full size (class `md-image`; a thumbnail already inside a link keeps that link); `thumb`, `left`, `right`, `frame` and the like are ignored. A name not found shows struck through. `<MarkdownEditor files>` makes its picker insert `[[File:Name]]`.
  - **Tabs and collapsed sections**, outside code blocks, nesting:

    ```
    ::: tabs
    == Attack Speed
    …
    == Light Speed Shots
    …
    :::

    ::: collapsed Upgrade costs
    …
    :::
    ```

    Tabs are `<div class="md-tabs">` with a `<section class="md-tab">` and `<h4 class="md-tab-title">` for each; the page's script turns the titles into tab buttons (`.md-tabbar`, the shown one `.on`, arrow keys move between them), and without it every tab shows under its title. A collapsed section is `<details class="md-collapsed">` with the title as its `<summary>` ("More" when none is given). The editor has a button for each.
- **Built-in enhancements**, so an app needs no script for them. The page's own script does them, and the app's stylesheet styles their classes:
  - `<Markdown sortable>`: its tables sort by a column when a heading is clicked (`th[data-sort="asc"|"desc"|"none"]`);
  - `<ThemeToggle default="dark" />`: a button between the stylesheet's two themes. The default is `:root`; the other is `:root[data-theme="light"]` (or `"dark"`). The browser remembers the choice;
  - `<MarkdownEditor links={…} known={page_exists(w, _)} images={image_search(w, _)} files={image_url(w, _)} />`, just before a Markdown text field (a textarea) in a form: formatting buttons, an image picker and a live preview from `POST /_markdown`. Its lookups are signed into the page, which carries no names or images: the preview asks `known` of each name the text links to and `files` for each `[[File:Name]]`, and the picker is a box that asks `images` (`POST /_lookup`) as someone types, for `"address|caption"` lines (a few dozen at most); with `files`, it inserts an image by its name. Each runs as the person editing, under the read policies. It has write/preview tabs on narrow screens. A save that's refused (a `conflict`, a rate limit) comes back with the text the person wrote put back and a note, kept in the browser tab while it was sent. Its ▦ button opens a grid of fields for the table at the cursor (or a new one): add, remove and move rows, add and remove columns, line each column up; Done writes the table back with its columns lined up. Markdown tables have no merged cells, so neither does the grid. Classes: `editor`, `editor-bar`, `editor-panes`, `editor-preview`, `editor-images` (with `editor-images-found`), `editor-tabs`, `editor-kept`, `editor-table` (with `editor-table-tools`, `editor-table-scroll`, `editor-table-row`), and with `visual` `editor-mode`, `editor-visual`, `editor-locked` (with `editor-locked-tools`, `editor-locked-body`), `editor-atom` and `editor-wl`.
  - `<MarkdownEditor visual>` adds a switch between Markdown and Visual, remembered in the browser; it opens as Markdown. Visual edits the text as it will look: paragraphs, headings, lists and quotes in place, with bold, italic, struck, code and links, and the toolbar acting on them. Other parts (a table, tabs, a collapsed section, code, HTML, a nested list) show as the page will, locked, and open as Markdown, or a table in the grid. `{{Name}}` and `[[File:…]]` show as chips, kept as written. The text field is still what is sent, so a refused save, moderation and agents all see Markdown. A part nobody changed goes back exactly as it was written, so a visual edit changes only the parts edited. A paste brings plain text, never markup. The script (`lang/gogen/rt/visual.js`) is served apart, cached for good, and loaded only when someone switches to Visual, so pages that only show text never load it.
- **Description:** `<Description>{…}</Description>`, like `<Title>`, is the page's `<meta name="description">` (and its link-preview description), at most 300 characters.
- **Canonical:** `<Canonical>{url_of(page_screen(w, p.title))}</Canonical>` is the page's one address for search engines, when it can be reached at more than one (a tenant's own domain, a query string): its `<link rel="canonical">` and `og:url`. A path is made absolute with `--base-url`; with no base, a path writes nothing.
- **Robots:** `<Robots>noindex</Robots>` is the page's `<meta name="robots">`, for a page search engines shouldn't list (an edit form, a page's old revision).
- **Status:** `<Status>404</Status>` is the page's HTTP status, for a "no such page" page that still shows the site around it (a link to a page not written yet, say): search engines then drop the address instead of listing a soft 404. Empty is 200, as `<Status>{if p == none { "404" } else { "" }}</Status>`. A page with another status isn't kept in the page cache.
- **ShareImage:** `<ShareImage>{path(url_of(w.banner))}</ShareImage>` is the picture a link to the page shows when it's shared in chat apps and on social sites: its `og:image`, with a large card. A path is made absolute with `--base-url`. Without one, a page with a description gets a small card.
- **Images load without moving the page:** `<Image>` and `[[File:…]]` images in Markdown show uploads with their `width` and `height`, so the browser keeps their space before they load. Each upload's size is read once, from its header at upload (no pixels decoded), and kept beside the file (`<key>.size`); pages get it from memory after that, and a size unused for 30 days is let go from memory (it comes back from that small file). They also load only as they near the screen: the browser's own `loading="lazy"`, no script. For a picture at the top of the page, like a banner, write `<Image eager={true}>`: it loads with the page, first (`fetchpriority="high"`).
- **Icons:** when the app's assets have a `favicon.svg`, `favicon.png` or `favicon.ico` (and `apple-touch-icon.png`), every page links them, and `/favicon.ico` serves the app's.
- **Rich text fields:** `mentions={view(…)}` and `autocomplete={view(…)}` name a view of choices, in which `typed` is what has been typed; `unfurl={view}` turns a pasted link into a preview card.
- **A row shown as text** shows its `display`, or else its `name`, `title`, `label` or `subject`.
- **Classes:** `class="…"`, or a list: its entries that aren't none, joined with a space between each, `class={["todo", when(t.completed, "completed"), when(editing == t, "editing")]}`. `when(c, "x")` is `"x"` when `c` holds, else none (a `Text?`: anywhere else, say what none means, `when(c, "x").default("")`). Every class name written, and each of the theme's `classes`, is checked against the app's stylesheets when they are beside the spec in `assets/`: one none of them defines is `UI_CLASS_UNKNOWN` (a warning, with the one meant), a typo or a rule missing. A class from a function's result isn't checked.
- **Styling:** `class="…"` on any element (its own classes, instead of the theme's for its kind), and the app's `theme`:
  - `stylesheets [ … ]` (linked in this order: the later win), `custom` CSS and a `logo`;
  - `brand json { href, label, image, alt }`, a link to whoever made the app at the foot of every page;
  - `lang "en"`, the pages' language (`<html lang>`), for screen readers and search engines: "en" when not said; it may read the database (a wiki's own language);
  - `avatar_colors [ "#…", … ]`, the backgrounds of generated avatars (one picked by the person's id);
  - `tokens json { accent: "#2f6feb" }`, which become CSS variables;
  - `classes { button: "…", … }`, the class names for the runtime's own markup. One nothing reads is a warning (`THEME_CLASS_UNKNOWN`). The runtime's own pages (`/_agents`) use `bar` and `brand` for their top bar and its link home, and `generated_section` for their sections.

  The runtime has no styling of its own.
- **Generated screens:** an action no screen, API route or channel offers gets a form at `/_auto/actions/<name>`; a row view no screen lists gets a list at `/_auto/views/<name>`; `/_auto` indexes them. `node lang/cli.ts scaffold <spec>` prints them as source to copy in.

### Cutting the repetition

Three things keep screens short, and each is written out into ordinary screens before anything else reads them, so a page's reads, who may open it and what it shows are exactly what they look like.

**Access policies.** A requirement that many screens share, with where to send a visitor who fails it, gets a name:

```
policy staff: is_staff(actor) else go sign_in_screen flash "Staff only."
policy members: actor != none else forbidden
screen desk { route "/desk"  layout app  require staff  … }
```

`require staff` is the screen's first `require`, ahead of its own (a screen may add more, as before). `require public` and `require signed_in` are as they were. A policy nobody declared is `POLICY_UNKNOWN`, with the nearest name. Each screen has its own copy of the condition, so a screen reads alone.

**Forms that navigate.** `<Form to={screen}>` is a GET to the screen: its fields are the screen's parameters, sent in the address's query, for a search, a filter or a report:

```
screen households(typed: Text?, status: Status?) {
  route "/households"
  layout app
  <Fill name=main>
    <Form to={households}>
      <Field name=typed kind=text placeholder="Search" />
      <Field name=status kind=choice from={[active, inactive]} />
      <Submit label="Find" />
    </Form>
    <List of={find_households(typed, status)} as=h>…</List>
  </Fill>
}
```

- **Fields and parameters:** each field is a parameter of the screen, and a required one needs a field. An empty field is none, so an optional parameter's filter is off.
- **Address parts can't be fields** (`FORM_TO_ROUTE`): a GET can't change a path, so give the part in the call, `<Form to={bikes(active)}>`, or take it out of the route so it travels in the query. A call may fix only address parts (`FORM_TO_ARGUMENT`), since the form's own query is the rest.
- **Types:** text, numbers, yes/no, choices and references. A parameter of another type (a time) can't come from a field (`FORM_TO_TYPE`).
- **No outcomes:** an `<On>` has no place in it (`FORM_TO_ON`): it goes to the screen. `auto_submit` submits when a field changes, for a filter.
- **Who sees it:** the form shows what the screen shows, so the screen's own access and requirements decide, as for any link.

**Components that take children.** A component with a `<Slot />` in its body is written out where it is used: its parameters become `{let …}`s (named so that a variable of the user's called the same is not captured), and what the user wrote between its tags goes where the `<Slot />` is.

```
component Card(title: Text, note: Text?) {
  <section class="card">
    <h1>{title}</h1>
    <Slot />
    <div class="actions"><Slot name=actions /></div>
  </section>
}
<Card title="Today">
  <span>the body</span>
  <Fill name=actions><Button action={start(shop)} text="Start" /></Fill>
</Card>
```

- **A named place** is a `<Slot name=…>`, filled by a `<Fill name=…>` between the tags; everything else the user wrote goes to the unnamed `<Slot />`. A fill for a place the component hasn't is `UI_FILL`, and a `<Fill>` anywhere else, or a `<Slot>` in a screen, is an error. (A layout's `<Slot name=…>` is the same element: a place something goes.)
- **Components can use components,** and pass their own content along; one that uses itself, directly or through another, is `UI_COMPONENT_RECURSION`, since there's nothing to stop writing it out.
- **What it costs:** the component's markup is repeated at each use, so a page with many uses is larger than one that calls a function; a component without a `<Slot />` is still a function, cached as a fragment, so use that form for something with no content to pass. Arguments are not type-checked against the parameters (they become lets, typed by their values); an error in the body is reported where it is used.

### Real time

- **`updates live`** on a view (above).
- **`signal typing(room: Room) { to set(User where member(it, room)) carries { action: Text } require member(actor, room) }`** broadcasts something ephemeral and never stored, such as typing.
  - A page that shows `<Signal call={typing(room)} />` hears it, if its viewer is in `to` and `require` holds for them. A page sends it (`POST /_signal/typing:<room>`, or `crudspec.signal(key, fields)` in a page's script) if `require` holds for the sender; it reaches the pages of those in `to` at that moment, not the sender's own. Each one heard is a `crudspec:signal` event on the element.
  - `carries` lists what a page sends, by type (Text, Int, Bool), checked when it arrives; anything else is dropped. Who sent it the runtime adds (`from`: their id and display), so a page can't say it's someone else, and `check` warns of a carried `user_id` or the like (`SIGNAL_CARRIES`).
  - **`indicator`** shows who else is typing in the form beside it: the page sends `action: "start"` while someone types (at most once a second) and `"stop"` when they send or empty it, and shows the names of those who started in the last 5 seconds and haven't stopped. Its classes are the theme's `signal`, `signal_author` (the names) and `signal_active` (while anyone is). A signal shown as an indicator must carry `{ action: Text }`.
- **`channel presence(room: Room) { require member(actor, room)  on open present(room)  on close absent(room)  every Duration.seconds(50) refresh(room) }`** keeps a connection open and calls internal actions on its events.
