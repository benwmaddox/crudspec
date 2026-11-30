// Static checker for crudspec v2: name resolution and light typing for the logic,
// plus the UI rules in docs/LANGUAGE-v2.md (targets, form fields, permissions, reachability).
import { HTML_COMMON, HTML_ELEMENTS, OUTCOMES, REACT_ATTRS, TAG_OF, parse, pascal, type Decl, type El, type Expr, type Pos, type Spec, type Stmt } from "./parser.ts";
import { describe } from "./describe.ts";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { didYouMean } from "./didyoumean.ts";
import { showExpr } from "./review.ts";
import { BEHAVIOR_ATTRS, bindingTarget, declaredRefs, isBehavior, isBinding, stepsOf, type Target } from "./behaviors.ts";
import { APP_SETTINGS } from "./shapes.ts";
import { accountsPlan, withAccounts } from "./accounts.ts";
import { invitationsPlan, withInvitations } from "./invitations.ts";
import { languagesOf, translatable, placeholders, exprKey, RUNTIME_TEXT } from "./translate.ts";

export type Finding = { severity: "error" | "warning"; code: string; where: string; message: string; line: number; col?: number };

type T = { k: "any" } | { k: "ref"; e: string } | { k: "set"; e: string } | { k: "list"; of: T } | { k: "enum"; e: string } | { k: "scalar"; s: string } | { k: "none" };
const ANY: T = { k: "any" };
const S = (s: string): T => ({ k: "scalar", s });

// the spec types a Go binding carries, and the Go types for each (rt/gobind.go fits; bind/main.go specType)
export const GO_BINDING_TYPES: Record<string, string> = {
  Text: "string or []byte", Email: "string or []byte", Url: "string or []byte", Int: "int, int8…int64, uint…uint64 (a value that doesn't fit is refused)",
  Bool: "bool", Time: "time.Time", Duration: "time.Duration", "list of Text": "[]string",
};
const GO_TYPES = Object.keys(GO_BINDING_TYPES).filter((t) => !t.startsWith("list"));
// the value types a field, parameter or result can be (lang/types.ts fromType reads each)
// what other languages call the value types
// other languages' names for builtins (len for length), for the error that names crudspec's
const OTHER_FUNCTIONS: Record<string, string> = {
  len: "length(text), or count(rows)", size: "length(text), or count(rows)", strlen: "length(text)", downcase: "lower(text)", toLowerCase: "lower(text)", tolower: "lower(text)",
  upcase: "upper(text)", toUpperCase: "upper(text)", toupper: "upper(text)", strip: "trim(text)", includes: "contains(text, part)", include: "contains(text, part)",
  startsWith: "starts_with(text, start)", startswith: "starts_with(text, start)", isEmpty: "blank(x)", is_empty: "blank(x)", empty: "blank(x)", isBlank: "blank(x)",
  str: "text(x)", string: "text(x)", toString: "text(x)", to_s: "text(x)", concat: "a + b (text joined), or join(list, separator)", exists_in: "x in rows",
  find: "the(Entity where .field == value), or the row as a parameter (n: Note)", sum: "count(rows), or a running total kept in a field", now_time: "now",
};
const OTHER_TYPES: Record<string, string> = {
  String: "Text", string: "Text", str: "Text", varchar: "Text", text: "Text", UUID: "Text", uuid: "Text",
  Integer: "Int", integer: "Int", Number: "Int", number: "Int", Long: "Int", long: "Int", bigint: "Int", Float: "Decimal", float: "Decimal", Double: "Decimal", double: "Decimal", decimal: "Decimal", Money: "Decimal", money: "Decimal", Numeric: "Decimal", numeric: "Decimal",
  Boolean: "Bool", boolean: "Bool", bool: "Bool",
  DateTime: "Time", Timestamp: "Time", datetime: "Time", date: "Date", LocalDate: "Date", timestamp: "Time", Instant: "Time",
  JSON: "Json", json: "Json", Object: "Json", URL: "Url", URI: "Url", Uri: "Url", Html: "RichText", HTML: "RichText", Markdown: "RichText",
};
export const SCALAR_TYPES = ["Text", "Email", "Url", "Ip", "Int", "Decimal", "Bool", "Time", "Date", "Duration", "RichText", "File", "Password", "Json"];
// how many arguments a call has against how many it takes; x.f(a) counts x (the value it's called on)
const arity = (name: string, takes: number | string, given: number, recv?: boolean): string => {
  if (!recv) return `${name} takes ${takes} arguments, given ${given}`;
  const after = typeof takes === "number" ? takes - 1 : takes.split("–").map((x) => Number(x) - 1).join("–");
  return `x.${name}(…) takes ${after} arguments after the value it's called on (${name}(x, …) takes ${takes}), given ${given - 1}`;
};
export const BUILTINS: Record<string, [number, number]> = {      // name -> [min args, max args]
  plain: [1, 1], calls: [1, 1], toggle_sort: [2, 2], mentions: [1, 1], blank: [1, 1], present: [1, 1], authenticates: [2, 2], token: [1, 1], signed: [3, 3], signed_once: [3, 3], verify: [3, 3],
  join: [2, 2], split: [1, 2], chunks: [2, 2], sentence: [1, 1], any: [1, 1], count: [1, 1], first: [1, 2], last: [1, 2], distinct: [1, 1],
  words: [1, 1], initials: [1, 1], first_word: [1, 1], label: [1, 1], after: [2, 2], before_last: [2, 2], after_last: [2, 2], lower: [1, 1], upper: [1, 1], trim: [1, 1], length: [1, 1],
  contains: [2, 2], starts_with: [2, 2], replace: [3, 3], public_ip: [1, 1], scheme: [1, 1], port: [1, 1], host_within: [2, 2],
  url: [1, 1], url_of: [1, 1], host: [1, 1], path: [1, 1], with_host: [2, 2], text: [1, 1], rich: [1, 1], html: [1, 1], file: [3, 3], request_file: [1, 1], words_only: [1, 1],
  max: [2, 2], min: [2, 2], round: [1, 2], floor: [1, 1], ceil: [1, 1], abs: [1, 1],
  today: [0, 0], date: [3, 3], to_date: [1, 1], date_of: [1, 1], year: [1, 1], month: [1, 1], day: [1, 1], weekday: [1, 1],
  add_days: [2, 2], add_months: [2, 2], add_years: [2, 2], days_between: [2, 2], months_between: [2, 2], years_between: [2, 2],
  start_of_month: [1, 1], end_of_month: [1, 1], start_of_day: [1, 1], end_of_day: [1, 1], format_date: [2, 2], to_email: [1, 1], to_url: [1, 1], to_ip: [1, 1], to_decimal: [1, 1], default: [1, 2], in_app: [1, 1], when: [2, 2], join_classes: [1, 1], in_hours: [1, 1], in_minutes: [1, 1], cookie: [1, 1], download: [1, 1], matches: [2, 2], set: [1, 1],
};
// the externs the runtime has (lang/gogen/rt/externs.go): how many arguments each takes, and its result
export const RUNTIME_EXTERNS: Record<string, { params: number; returns: string; example: string }> = {
  web_push: { params: 7, returns: "Text", example: "(endpoint: Url, p256dh: Text?, auth: Text?, title: Text, body: Text, path: Url, badge: Int): Text effect push" },
  post_json: { params: 3, returns: "HttpReply", example: "(url: Url, body: Json, timeout: Duration): HttpReply effect http" },
  opengraph: { params: 1, returns: "OpenGraph", example: "(url: Url): OpenGraph? effect fetch" },
};
// what a theme may set: what the runtime reads of it (UI.Theme in lang/gogen/rt)
export const THEME_PROPS = ["stylesheets", "custom", "tokens", "classes", "logo", "brand", "avatar_colors", "lang"];
// the theme classes the runtime reads (sv.DC/dc in lang/gogen), and the scaffold's; an app's own
// widgets read others (lang/test/reference.test.ts keeps this list in step with the runtime)
// what a declaration is called in a finding: an export, a policy for rows (the old permission), or its kind and name
const label = (d: any): string => (d.file ? `export ${d.name}` : d.kind === "permission" ? `policy for rows of ${d.name}` : `${d.kind} ${d.name}`);
export const THEME_CLASSES = new Set(["skip_link", "avatar", "avatar_large", "bar", "brand", "button", "button_form", "choice", "choices", "dropdown", "dropdown_panel", "embed", "embed_body", "embed_content",
  "embed_description", "embed_image", "embed_title", "field", "fieldset", "form", "generated_section", "icon", "input", "pager", "picker_item", "row", "screen_reader", "selected", "signal", "signal_active", "signal_author", "submit"]);
export const WIDGETS = new Set(["copy_button", "share_button", "qr_link", "lightbox", "autocomplete", "push_permission"]);   // built in; apps declare their own
// the fields of the ambient objects with a fixed shape: request (rt.Ctx.ReqObj), and what a
// screen sees (rt/server.go's ambient)
const AMBIENT_FIELDS: Record<string, string[]> = {
  request: ["ip", "method", "identity", "user_agent", "session_token", "text", "cookies", "host"],
  theme: ["logo"], app: ["name", "version"], client: ["push_endpoint"],
};
const AMBIENT = new Set(["actor", "request", "query", "client", "app", "theme", "result", "back", "home", "input", "typed"]);

// source: the spec's text, for the comments agents read
// the source with each string's text taken out ("" left), but the code in its {…} kept: names used
// only in "{n} left" still count as used
export function withoutText(src: string): string {
  let out = "", i = 0;
  const str = (): string => {   // at a ", returns the string's {…} code, and moves past its closing "
    let code = ""; i++;
    while (i < src.length && src[i] !== '"' && src[i] !== "\n") {
      if (src[i] === "\\") { i += 2; continue; }
      if (src[i] === "{") {
        i++; let depth = 0;
        while (i < src.length && !(src[i] === "}" && depth === 0)) {
          if (src[i] === '"') { code += ` "" ${str()} `; continue; }
          if (src[i] === "{") depth++; else if (src[i] === "}") depth--;
          code += src[i++];
        }
        i++; code += " "; continue;
      }
      i++;
    }
    i++;
    return code;
  };
  while (i < src.length) { if (src[i] === '"') out += `"" ${str()}`; else out += src[i++]; }
  return out;
}

// the classes a stylesheet defines (.name in a selector); a url(…)'s .png is a name too, harmless
export function cssClasses(css: string): Set<string> {
  const out = new Set<string>();
  for (const m of css.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/\.(-?[_a-zA-Z][\w-]*)/g)) out.add(m[1]);
  return out;
}
// the class names written in a class value: its text, the text in when(…) and a class list
function classNames(e: any): { name: string; pos: any }[] {
  const out: { name: string; pos: any }[] = [];
  const walk = (x: any) => {
    if (!x || typeof x !== "object") return;
    if (Array.isArray(x)) { x.forEach(walk); return; }
    if (x.kind === "lit" && typeof x.value === "string") { for (const n of x.value.split(/\s+/)) if (n) out.push({ name: n, pos: x.pos }); return; }
    if (x.kind === "call" && !["when", "join_classes", "text"].includes(x.name)) return;   // a function's result: not checked here
    for (const [k, v] of Object.entries(x)) if (k !== "pos" && k !== "cond") walk(v);
  };
  walk(e);
  return out;
}

export function check(spec: Spec, opts: { source?: string; dir?: string } = {}): Finding[] {
  const out: Finding[] = [];
  const by = (kind: string) => new Map(spec.decls.filter((d) => d.kind === kind).map((d) => [d.name, d] as [string, Decl]));
  const enums = by("enum"), entities = new Map([...by("entity"), ...by("data")]), predicates = by("predicate"), fns = by("fn");
  const externs = by("extern"), actions = by("action"), views = by("view"), screens = by("screen"), components = by("component");
  // the account flows' screens and actions (lang/accounts.ts), which the app's own screens link to and call
  for (const g of [...withAccounts(spec, parse), ...withInvitations(spec, parse)]) { if (g.kind === "screen" && !screens.has(g.name)) screens.set(g.name, g); if (g.kind === "action" && !actions.has(g.name)) actions.set(g.name, g); }
  const layouts = by("layout"), channels = by("channel"), signals = by("signal"), gates = new Map([...by("gate"), ...by("writepolicy"), ...by("rowpolicy")]), identities = by("identity");
  // the app has an agent interface: agents call its views, never its screens
  const agentsCall = [...identities.values()].some((d: any) => d.source === "token");
  // the signals shown as an indicator somewhere (<Signal call={…} indicator />)
  const indicated = new Set<string>();
  { const walk = (x: any): void => { if (!x || typeof x !== "object") return; if (Array.isArray(x)) { x.forEach(walk); return; } if (x.kind === "el" && x.name === "signal" && x.attrs?.indicator === true && x.head?.name) indicated.add(x.head.name); for (const [k, v] of Object.entries(x)) if (k !== "pos") walk(v); }; walk(spec.decls); }
  const appDecl = spec.decls.find((d) => d.kind === "app");
  const actorEntity: string | undefined = appDecl?.props.actor?.name;
  const enumOf = new Map<string, string>();
  for (const e of enums.values()) for (const v of e.values) enumOf.set(v, e.name);
  const permissions = new Set(spec.decls.filter((d) => d.kind === "permission").map((d) => d.entity));
  const emitted = new Set<string>();
  const referencedActions = new Set<string>();
  let where = "";
  // in a test's condition: the rows the test made, which the condition may name (lang/testdecls.ts)
  let testRows: string[] = [];
  // where a finding is: a line, or a position (line and column) when the checker has one
  const at = (p: number | Pos | undefined): { line: number; col?: number } => (typeof p === "number" ? { line: p } : p ? { line: p.line, col: p.col } : { line: 0 });
  const err = (code: string, p: number | Pos | undefined, message: string) => out.push({ severity: "error", code, where, message, ...at(p) });
  const warn = (code: string, p: number | Pos | undefined, message: string) => out.push({ severity: "warning", code, where, message, ...at(p) });

  // an address built from text ("/w/" + w.slug + "/p/") is one the compiler can't check: when the
  // screen's route or its address field changes, the text goes on pointing at the old place
  {
    const prefixes = [...screens.values()].map((d: any) => ({ name: d.name, p: String(d.route ?? "").split(":")[0] })).filter((x) => x.p.length > 1);
    const seen = new Set<string>();
    const walk = (x: any, decl: any): void => {
      if (!x || typeof x !== "object") return;
      if (Array.isArray(x)) { x.forEach((y) => walk(y, decl)); return; }
      if (x.kind === "el" && x.attrs) { for (const [k, v] of Object.entries(x.attrs)) if (k !== "href" && k !== "to") walk(v, decl); walk(x.head, decl); walk(x.children, decl); walk(x.else, decl); return; }
      if (x.kind === "lit" && typeof x.value === "string" && x.value.startsWith("/") && x.value.length > 1 && !/^\/(_|files\/|assets\/|avatars\/|llms\.txt)/.test(x.value)) {
        const hit = prefixes.find((s) => x.value.startsWith(s.p) || s.p.startsWith(x.value));
        const key = `${x.pos?.line}:${x.pos?.col}`;
        if (hit && !seen.has(key)) {
          seen.add(key);
          where = label(decl);
          warn("LINK_TEXT", x.pos ?? decl.pos, `"${x.value}" builds an address of screen ${hit.name} by hand: write url_of(${hit.name}(…)) (path(url_of(…)) for a path) so the compiler checks it, and it follows the route`);
        }
        return;
      }
      for (const [k, v] of Object.entries(x)) if (k !== "pos") walk(v, decl);
    };
    for (const d of spec.decls) if (d.kind !== "test" && !(d as any).test) walk(d, d);   // a test may say an address as it should be
    where = "";
  }

  // address <field>: a row's address in routes is that field: one of its own, text, unique alone
  for (const e of by("entity").values() as any) {
    if (!e.address) continue;
    where = `entity ${e.name}`;
    const f = (e.fields ?? []).find((x: any) => x.name === e.address);
    if (!f) err("ADDRESS_FIELD", e.addressPos ?? e.pos, `address ${e.address}: ${e.name} has no field ${e.address}${didYouMean(e.address, (e.fields ?? []).map((x: any) => x.name))}`);
    else if (!(f.type?.kind === "named" && f.type.name === "Text" && !f.type.optional)) err("ADDRESS_FIELD", e.addressPos ?? e.pos, `address ${e.address}: a row's address is a required Text field; ${e.address} is ${f.type?.name ?? "not one"}${f.type?.optional ? "?" : ""}`);
    else if (!(e.uniques ?? []).some((u: string[]) => u.length === 1 && u[0] === e.address)) err("ADDRESS_UNIQUE", e.addressPos ?? e.pos, `address ${e.address}: two rows can't share an address; add unique (${e.address})`);
  }
  where = "";

  // tests (docs/testing.md): each step names what the app has, and the rows the test made
  {
    const testNames = new Set<string>();
    const stored = new Map([...by("entity"), ...by("singleton")]);
    for (const t of spec.decls.filter((d) => d.kind === "test") as any[]) {
      where = `test "${t.name}"`;
      if (testNames.has(t.name)) err("TEST_DUPLICATE", t.pos, `two tests are called "${t.name}": name each by what it shows`);
      testNames.add(t.name);
      const made = new Map<string, string | undefined>();   // name -> entity
      const value = (x: any, what: string) => {
        if (!x) return;
        if (x.kind === "lit" || (x.kind === "neg" && x.expr?.kind === "lit") || (x.kind === "unary" && x.expr?.kind === "lit")) return;
        if (x.kind === "name") { if (made.has(x.name) || enumOf.has(x.name) || x.name === "none" || x.name === "true" || x.name === "false") return; err("TEST_NAME", x.pos ?? t.pos, `${what}: ${x.name} isn't a row this test made before it, nor an enum value${didYouMean(x.name, [...made.keys(), ...enumOf.keys()])}`); return; }
        if (x.kind === "field" && x.target?.kind === "name" && enums.has(x.target.name)) return;
        err("TEST_ARG", x.pos ?? t.pos, `${what} is a value as written ("text", 12, true, none, an enum value) or a row this test made: work anything else out in an expect`);
      };
      const name = (n: string, p: Pos, entity: string | undefined) => { if (made.has(n)) err("TEST_NAME_TWICE", p, `${n} is made twice in this test: name the second differently`); made.set(n, entity); };
      for (const s of t.steps) {
        // expect forbiden: a slip for an outcome, not a condition
        if (s.kind === "expect" && s.cond?.kind === "name" && !made.has(s.cond.name) && !enumOf.has(s.cond.name) && didYouMean(s.cond.name, OUTCOMES))
          err("TEST_OUTCOME", s.pos, `expect ${s.cond.name}: an outcome is ${OUTCOMES.join(", ")}, written on the run's line${didYouMean(s.cond.name, OUTCOMES)}`);
        // fake <extern> returns <value>: an extern of the app's, with a result to stand in for
        if (s.kind === "fake") {
          const x: any = externs.get(s.extern);
          if (!x) err("TEST_FAKE", s.pos, `fake ${s.extern}: no extern is called ${s.extern}${didYouMean(s.extern, [...externs.keys()])}`);
          else if (!x.returns) err("TEST_FAKE", s.pos, `fake ${s.extern}: the extern gives nothing, so there is nothing to stand in for (its calls are counted all the same: calls("${s.extern}"))`);
          continue;
        }
        if (s.kind === "create") {
          const e = stored.get(s.entity);
          if (!e) { err("TEST_ENTITY", s.pos, `create ${s.entity}: no entity is called ${s.entity}${didYouMean(s.entity, [...stored.keys()])}`); name(s.save, s.pos, undefined); continue; }
          for (const f of s.fields) {
            if (!e.fields.some((x: any) => x.name === f.name)) err("TEST_FIELD", f.pos, `${s.entity} has no field ${f.name}${didYouMean(f.name, e.fields.map((x: any) => x.name))}`);
            value(f.value, `${s.entity}.${f.name}`);
          }
          name(s.save, s.pos, s.entity);
        } else if (s.kind === "run") {
          const target: any = actions.get(s.call) ?? views.get(s.call);
          if (!target) { err("TEST_CALL", s.pos, `run ${s.call}: no action or view is called ${s.call}${didYouMean(s.call, [...actions.keys(), ...views.keys()])}`); continue; }
          const ps = (target.params ?? []).map((p: any) => p.name);
          if (s.args.length > ps.length) err("TEST_ARG", s.pos, `${s.call} takes ${ps.length} argument${ps.length === 1 ? "" : "s"} (${ps.join(", ")}), not ${s.args.length}`);
          s.args.forEach((a: any, i: number) => value(a, `${s.call}'s ${ps[i] ?? "argument " + (i + 1)}`));
          for (const [k, v] of Object.entries(s.named)) { if (!ps.includes(k)) err("TEST_ARG", (v as any).pos ?? s.pos, `${s.call} has no parameter ${k}${didYouMean(k, ps)}`); value(v, `${s.call}'s ${k}`); }
          if (s.by && !made.has(s.by)) err("TEST_NAME", s.pos, `by ${s.by}: no row this test made is called ${s.by}${didYouMean(s.by, [...made.keys()])}`);
          else if (s.by && actorEntity && made.get(s.by) && made.get(s.by) !== actorEntity) err("TEST_ACTOR", s.pos, `by ${s.by}: who runs it is a ${actorEntity}, and ${s.by} is a ${made.get(s.by)}`);
          if (s.expect && !OUTCOMES.includes(s.expect)) err("TEST_OUTCOME", s.pos, `expect ${s.expect}: an outcome is ${OUTCOMES.join(", ")}${didYouMean(s.expect, OUTCOMES)}`);
          if (s.rows !== undefined && (!views.has(s.call) || !(target as any).rows)) err("TEST_ROWS", s.pos, `expect ${s.rows} rows is for a view that gives rows; ${s.call} doesn't`);
          if (s.save) { if (s.untyped) err("TEST_RESULT_TYPE", s.pos, `as ${s.save}: what ${s.call} gives isn't a row the test can tell the type of; write it: as ${s.save}: <Entity>`); name(s.save, s.pos, s.saveType?.name ?? s.savedEntity); }
        }
      }
    }
    where = "";
  }

  // Required references in a circle: no row of them can be created first (a team needs its lead, the lead a team)
  {
    const reqRefs = (d: any): string[] => (d.fields ?? []).filter((f: any) => f.type?.kind === "named" && !f.type.optional && by("entity").get(f.type.name)?.kind === "entity").map((f: any) => f.type.name);
    const reported = new Set<string>();
    for (const d of by("entity").values()) {
      const path: string[] = [];
      const seen = new Set<string>();
      const dfs = (n: string): string[] | undefined => {
        if (n === d.name && path.length) return [...path, n];
        if (seen.has(n)) return undefined;
        seen.add(n); path.push(n);
        for (const t of reqRefs(by("entity").get(n))) { const c = dfs(t); if (c) return c; }
        path.pop(); return undefined;
      };
      const cycle = dfs(d.name);
      if (!cycle) continue;
      const k = [...new Set(cycle)].sort().join(",");
      if (reported.has(k)) continue;
      reported.add(k); where = d.name;
      err("REF_CYCLE_REQUIRED", d.pos, `required references go round: ${cycle.join(" -> ")}, so no row of them can be created first. Make one of them optional (T?)`);
    }
  }

  // Duplicate names in the same namespace.
  const seen = new Map<string, number>();
  for (const d of spec.decls) {
    if (["trigger", "workflow", "permission"].includes(d.kind)) continue;
    // actions and views are called alike; entities, data shapes and enums are all types
    const ns = ["action", "view"].includes(d.kind) ? "callable" : ["entity", "singleton", "data", "enum", "subset"].includes(d.kind) ? "type" : ["gate", "policy", "writepolicy", "rowpolicy"].includes(d.kind) ? "policy" : ["fn", "predicate"].includes(d.kind) ? "fn" : d.kind;
    const key = `${ns}:${d.name}`;
    if (seen.has(key)) { where = d.name; err("DUPLICATE", d.pos, `${d.name} is declared twice${ns === "type" ? " (as a type: an entity, a data shape or an enum)" : d.kind === "fn" || d.kind === "predicate" ? " (functions of one name need different first parameter types)" : ""}`); }
    seen.set(key, d.pos.line);
    // a parameter list names each once
    const ps = (d as any).params;
    if (Array.isArray(ps)) for (const [i, p] of ps.entries()) if (ps.findIndex((q: any) => q.name === p.name) < i) { where = `${label(d)}`; err("DUPLICATE_PARAM", p.pos ?? d.pos, `${d.name} has two parameters named ${p.name}`); }
  }

  const typeOf = (t: any): T => {
    if (!t) return ANY;
    if (t.kind === "set") return { k: "set", e: t.of };
    if (t.kind === "list") return { k: "list", of: typeOf(t.of) };
    if (entities.has(t.name)) return { k: "ref", e: t.name };
    if (enums.has(t.name)) return { k: "enum", e: t.name };
    return S(t.name);
  };
  const fieldOf = (e: string, f: string, line: number | Pos): T => {
    if (["id", "created", "updated"].includes(f)) return f === "id" ? S("Int") : S("Time");
    const ent = entities.get(e);
    if (!ent) return ANY;
    const fd = ent.fields.find((x: any) => x.name === f);
    if (!fd) { err("UNKNOWN_FIELD", line, `${e} has no field ${f}${didYouMean(f, ["id", "created", "updated", ...ent.fields.map((x: any) => x.name)])}`); return ANY; }
    return typeOf(fd.type);
  };

  type Scope = { vars: Map<string, T>; row?: string; orderRow?: string; inWorkflow?: boolean; inView?: boolean; ui?: boolean; api?: boolean; noPrivate?: string; input?: string[] };
  const withRow = (sc: Scope, row: string): Scope => ({ ...sc, row });
  const child = (sc: Scope): Scope => ({ ...sc, vars: new Map(sc.vars) });

  function expr(e: Expr | undefined, sc: Scope): T {
    if (!e) return ANY;
    switch (e.kind) {
      case "lit": return e.value === null ? { k: "none" } : S(typeof e.value === "string" ? "Text" : typeof e.value === "number" ? "Int" : "Bool");
      case "duration": return S("Duration");
      case "interp": for (const p of e.parts) expr(p, sc); return S("Text");   // text with {…} in it
      case "now": return S("Time");
      case "it": if (!sc.row) { err("IT_OUTSIDE_WHERE", e.pos, "'it' outside a where"); return ANY; } return { k: "ref", e: sc.row };
      case "rowfield": if (!sc.row) { err("ROWFIELD_OUTSIDE_WHERE", e.pos, `.${e.name} is a field of the row in a where (Note where .${e.name} == …); here there is no such row: name it, as in ${where.startsWith("policy for rows of ") ? `${snake(where.slice("policy for rows of ".length))}.${e.name} (in a policy for rows of E, the row is called by the entity's name, in lower case)` : `row.${e.name} (a schedule's for x in E where … calls it x; an action, a view's parameter or a loop calls it by its own name)`}`); return ANY; }
        if (sc.noPrivate && (entities.get(sc.row) as any)?.fields.find((f: any) => f.name === e.name)?.private)
          err("PRIVATE_FIELD", e.pos, `${sc.row}.${e.name} is private, so it can't go in ${sc.noPrivate}`);
        return fieldOf(sc.row, e.name, e.pos);
      case "name": {
        if (sc.vars.has(e.name)) return sc.vars.get(e.name)!;
        if (e.name === "actor") return actorEntity && entities.has(actorEntity) ? { k: "ref", e: actorEntity } : ANY;
        // what only a screen sees: the app's name and version, its theme, the client, a form's input,
        // what is typed in a picker, the back and home links; and the address's query, an API route too
        const SEEN_BY: Record<string, string> = { theme: "its logo", app: "the app's name and version", client: "the browser's push endpoint", input: "what a form sent", typed: "what is typed in a picker" };
        // (query is an API route's: a screen has its address's values as its parameters; back and
        // home are where a link goes, to={back}, not values)
        if ((e.name === "query" && !sc.api || e.name === "back" || e.name === "home") && !sc.vars.has(e.name)) { err("UNKNOWN_NAME", e.pos, e.name === "query" ? "query is an API route's (its address's query); a screen takes its address's values as its parameters" : `${e.name} is where a link goes (to={${e.name}}), not a value`); return ANY; }
        if (SEEN_BY[e.name] && !sc.ui && !sc.vars.has(e.name)) { err("UNKNOWN_NAME", e.pos, `${e.name} is what a screen sees (${SEEN_BY[e.name]}); an action, view or function hasn't it`); return ANY; }
        if (AMBIENT.has(e.name)) return ANY;
        if (enumOf.has(e.name)) return { k: "enum", e: enumOf.get(e.name)! };
        if (entities.get(e.name)?.singleton) return { k: "ref", e: e.name };
        if (["get", "write"].includes(e.name) || identities.has(e.name)) return ANY;
        // An order-by may name the row's fields bare, as v1 views do.
        if (sc.orderRow && (["created", "updated", "id"].includes(e.name) || entities.get(sc.orderRow)?.fields.some((f: any) => f.name === e.name))) return fieldOf(sc.orderRow, e.name, e.pos);
        if (entities.has(e.name)) return S("Entity");
        if (views.has(e.name) || screens.has(e.name)) return S("Reference");
        if (actions.has(e.name)) { referencedActions.add(e.name); return S("Reference"); }
        if (["null", "nil", "undefined", "NULL", "None"].includes(e.name)) { err("UNKNOWN_NAME", e.pos, `unknown name ${e.name}: crudspec writes none`); return { k: "none" }; }
        err("UNKNOWN_NAME", e.pos, `unknown name ${e.name}${didYouMean(e.name, [...sc.vars.keys(), ...testRows, ...AMBIENT, ...entities.keys(), ...views.keys(), ...screens.keys(), ...actions.keys(), ...enumOf.keys(), ...identities.keys(), "get", "write", "none", "not", "true", "false", "and", "or", ...(sc.orderRow ? ["created", "updated", "id", ...(entities.get(sc.orderRow)?.fields ?? []).map((f: any) => f.name)] : [])])}`); return ANY;
      }
      case "field": {
        const t = expr(e.target, sc);
        // input, in a form's reactions, is what the form sent: its action's parameters
        const known = e.target.kind === "name" && !sc.vars.has(e.target.name) ? (e.target.name === "input" ? sc.input : AMBIENT_FIELDS[e.target.name]) : undefined;
        if (known && !known.includes(e.name))
          err("UNKNOWN_FIELD", e.pos, `${e.target.name} has no field ${e.name}${didYouMean(e.name, known) || `; its fields are ${known.join(", ")}`}`);
        if (t.k === "ref" && sc.noPrivate && (entities.get(t.e) as any)?.fields.find((f: any) => f.name === e.name)?.private)
          err("PRIVATE_FIELD", e.pos, `${t.e}.${e.name} is private, so it can't go in ${sc.noPrivate}`);
        if (t.k === "ref") return fieldOf(t.e, e.name, e.pos);
        return ANY;
      }
      case "unary": expr(e.arg, sc); return e.op === "not" ? S("Bool") : ANY;
      case "binary": {
        const l = expr(e.left, sc), r = expr(e.right, sc);
        if (["==", "!="].includes(e.op) && l.k === "ref" && r.k === "ref" && l.e !== r.e) err("TYPE_MISMATCH", e.pos, `${l.e} compared with ${r.e}`);
        if (["==", "!="].includes(e.op) && l.k === "enum" && r.k === "enum" && l.e !== r.e) err("TYPE_MISMATCH", e.pos, `${l.e} compared with ${r.e}`);
        if (["==", "!="].includes(e.op) && ((l.k === "enum" && r.k === "ref") || (l.k === "ref" && r.k === "enum"))) err("TYPE_MISMATCH", e.pos, `${l.k === "enum" ? l.e : (l as any).e} compared with ${r.k === "enum" ? r.e : (r as any).e} (is a parameter hiding an enum value?)`);
        if (["+"].includes(e.op) && (l.k === "set" || r.k === "set")) return l.k === "set" ? l : r;
        return ["==", "!=", "<", "<=", ">", ">=", "in", "and", "or", "implies"].includes(e.op) ? S("Bool") : (l.k === "any" ? r : l);
      }
      case "if": expr(e.cond, sc); { const a = expr(e.then, sc); const b = expr(e.else, sc); return a.k === "none" ? b : a; }
      case "listlit": case "setlit": { let t: T = ANY; for (const i of e.items) t = expr(i, sc); return { k: "list", of: t }; }
      case "json": for (const v of Object.values(e.fields)) expr(v as Expr, sc); return S("Json");
      case "query": case "all": case "listq": {
        if (!entities.has(e.entity)) { err("UNKNOWN_ENTITY", e.pos, `unknown entity ${e.entity}${didYouMean(e.entity, entities.keys())}`); return ANY; }
        const rs = withRow(sc, e.entity);
        expr(e.where, rs); expr(e.order, { ...rs, orderRow: e.entity }); expr(e.limit, sc);
        if (e.kind === "all") expr(e.cond, rs);
        if (e.kind === "query" && e.map) expr(e.map, rs);
        if (e.kind === "listq") return { k: "list", of: e.map ? expr(e.map, rs) : { k: "ref", e: e.entity } };
        if (e.kind === "all" || e.op === "exists") return S("Bool");
        if (e.op === "count" || e.op === "sum" || e.op === "avg") return S("Int");
        if (e.op === "set") return { k: "set", e: e.entity };
        return { k: "ref", e: e.entity };
      }
      case "extern": {
        const x = externs.get(e.name);
        if (!x) { err("UNKNOWN_EXTERN", e.pos, `unknown extern ${e.name}${didYouMean(e.name, externs.keys())}`); }
        else {
          const allowed = sc.inWorkflow || x.effect === "pure" || (sc.inView && x.effect === "fetch");
          if (!allowed) err("EXTERN_OUTSIDE_WORKFLOW", e.pos, `extern ${e.name} (effect ${x.effect}) called outside a workflow step`);
          const n = e.args.length + Object.keys(e.named).length;
          if (n !== x.params.length) err("ARITY", e.pos, `${e.name} takes ${x.params.length} arguments, given ${n}`);
        }
        for (const a of [...e.args, ...Object.values(e.named)]) expr(a as Expr, sc);
        return x?.returns ? typeOf(x.returns) : ANY;
      }
      case "call": {
        for (const a of [...e.args, ...Object.values(e.named)]) expr(a as Expr, sc);
        const n = e.args.length + Object.keys(e.named).length;
        const d = predicates.get(e.name) ?? fns.get(e.name);
        if (d) {
          if (n !== d.params.length) err("ARITY", e.pos, arity(d.overloadOf ?? e.name, d.params.length, n, e.recv));
          return d.kind === "predicate" ? S("Bool") : typeOf(d.returns);
        }
        if (screens.has(e.name)) { checkArgs(screens.get(e.name)!, e, "screen"); return S("Screen"); }
        if (views.has(e.name)) { const vd = views.get(e.name)!; if (sc.ui && vd.noPeople) err("PEOPLE_NO_OFFERED", e.pos, `view ${e.name} says callers api: only agents call it, so no screen shows it`); checkArgs(vd, e, "view"); return ANY; }
        if (spec.decls.some((x) => x.kind === "api" && x.name === e.name)) return S("Url");
        const b = BUILTINS[e.name];
        if (!b && actions.has(e.name)) { err("UNKNOWN_FUNCTION", e.pos, `${e.name} is an action, not a function: a page calls it with <Button action={${e.name}(…)}> or <Form action={${e.name}(…)}>, and an agent through the API`); return ANY; }
        if (!b && OTHER_FUNCTIONS[e.name] && !fns.has(e.name)) { err("UNKNOWN_FUNCTION", e.pos, `unknown function ${e.name}; crudspec writes ${OTHER_FUNCTIONS[e.name]}`); return ANY; }
        if (!b && spec.overloads?.[e.name]) return ANY;   // which one: the type pass picks it, or says why it can't
        if (!b) { err("UNKNOWN_FUNCTION", e.pos, `unknown function ${e.name}${didYouMean(e.name, [...fns.keys(), ...predicates.keys(), ...Object.keys(BUILTINS), ...views.keys(), ...externs.keys(), ...screens.keys(), ...actions.keys(), ...spec.decls.filter((x) => x.kind === "api").map((x) => x.name)])}`); return ANY; }
        if (n < b[0] || n > b[1]) err("ARITY", e.pos, e.recv ? arity(e.name, b[0] === b[1] ? b[0] : `${b[0]}–${b[1]}`, n, true) : `${e.name} takes ${b[0] === b[1] ? b[0] : `${b[0]}–${b[1]}`} arguments, given ${n}`);
        if (e.name === "set" && e.args[0]) { const t = expr(e.args[0], sc); if (t.k === "ref") return { k: "set", e: t.e }; }
        // calls("send_sms"): how many times this test called the extern (docs/testing.md)
        if (e.name === "calls") {
          const a0: any = e.args[0];
          if (!where.startsWith("predicate __test_") && !where.startsWith("fn __test_")) err("TEST_CALLS", e.pos, "calls(…) counts a test's calls of an extern: it is for a test's expect");
          else if (a0?.kind !== "lit" || typeof a0.value !== "string" || !externs.has(a0.value)) err("TEST_CALLS", e.pos, `calls takes an extern's name in quotes: calls("send_sms")${a0?.kind === "lit" ? didYouMean(String(a0.value), [...externs.keys()]) : ""}`);
          return S("Int");
        }
        // matches(.f, q) searches a field the entity says is searched: searchable
        if (e.name === "matches" && e.args[0]?.kind === "rowfield" && sc.row) {
          const f = entities.get(sc.row)?.fields.find((x: any) => x.name === e.args[0].name);
          if (f && !f.searchable) warn("MATCHES_UNSEARCHABLE", e.args[0].pos ?? e.pos, `matches searches ${sc.row}.${f.name}, which isn't marked searchable: mark it (${f.name}: … searchable), so the spec says it is searched`);
        }
        // url_of takes a screen or route with its arguments (url_of(home())), or a file
        if (e.name === "url_of" && e.args[0]?.kind === "name" && (screens.has(e.args[0].name) || spec.decls.some((x) => x.kind === "api" && x.name === e.args[0].name)))
          err("URL_OF_CALL", e.pos, `url_of takes ${e.args[0].name} with its arguments: url_of(${e.args[0].name}(…))`);
        // list functions take the list first; a scalar there is a mistake (first(1, l) for first(l, 1))
        if (["first", "last", "join", "chunks", "distinct", "any", "sentence"].includes(e.name) && e.args[0]) {
          const t0 = expr(e.args[0], sc);
          if (t0.k === "scalar" && !(e.name === "chunks" && t0.s === "Text")) err("BUILTIN_ARGUMENT", e.pos, `${e.name} takes a list first: ${e.name}(list${b[1] > 1 ? ", …" : ""}), given a ${t0.s}`);
          if (e.name === "join") return S("Text");
          if ((e.name === "first" || e.name === "last") && t0.k === "list") return n > 1 ? t0 : t0.of;
        }
        if (["words", "length", "count"].includes(e.name)) return S("Int");
        if (e.name === "split") return { k: "list", of: S("Text") };
        return ANY;
      }
    }
    return ANY;
  }

  function checkArgs(d: Decl, e: any, what: string) {
    const params = d.params ?? [];
    const n = e.args.length;
    if (n > params.length) err("ARITY", e.pos ?? d.pos, `${what} ${d.name} takes at most ${params.length} arguments, given ${n}`);
    for (const k of Object.keys(e.named ?? {})) if (!params.some((p: any) => p.name === k)) err("UNKNOWN_ARGUMENT", e.pos ?? d.pos, `${what} ${d.name} has no parameter ${k}${didYouMean(k, params.map((p: any) => p.name))}`);
    // a link to a screen gives what its address needs: each required parameter, and each the route names
    if (what === "screen") {
      const given = new Set<string>([...params.slice(0, n).map((p: any) => p.name), ...Object.keys(e.named ?? {})]);
      const inRoute = new Set([...String(d.route ?? "").matchAll(/:(\w+)/g)].map((m) => m[1]));
      for (const p of params) if (!given.has(p.name) && (inRoute.has(p.name) || !(p.type.kind === "named" && p.type.optional)))
        err("LINK_ARGS", e.pos ?? d.pos, `a link to screen ${d.name} without its parameter ${p.name}${inRoute.has(p.name) ? ` (its address, ${d.route}, has it)` : ""}`);
    }
  }

  function stmts(ss: Stmt[], sc: Scope) { for (const s of ss) stmt(s, sc); }
  function stmt(s: Stmt, sc: Scope) {
    switch (s.kind) {
      case "require": expr(s.cond, sc); return;
      case "reject": return;
      case "let": sc.vars.set(s.name, expr(s.value, sc)); return;
      case "result": expr(s.value, sc); return;
      case "touch": expr(s.target, sc); return;
      case "callstmt": expr(s.call, sc); return;
      case "rate_limit":
        expr(s.by, sc);
        if (typeof s.n === "number" && s.n < 1) err("RATE_LIMIT_NEVER", s.pos, `rate_limit ${s.n} per …: no call is ever let through; the limit is how many calls a period allows (1 or more)`);
        if (s.per?.kind === "duration" && s.per.amount <= 0) err("RATE_LIMIT_NEVER", s.pos, "rate_limit … per 0: a period is longer than nothing (per Duration.minutes(1))");
        if (s.per && s.per.kind !== "duration") err("RATE_LIMIT_PERIOD", s.per.pos ?? s.pos, `rate_limit … per takes a period as written (per Duration.minutes(3), per Duration.hours(1))`);
        return;
      case "create": {
        const ent = entities.get(s.entity);
        if (!ent) { err("UNKNOWN_ENTITY", s.pos, `unknown entity ${s.entity}${didYouMean(s.entity, entities.keys())}`); return; }
        const given = new Set<string>();
        for (const a of s.fields) {
          given.add(a.name); expr(a.value, sc);
          if (!ent.fields.some((f: any) => f.name === a.name)) err("UNKNOWN_FIELD", a.pos ?? s.pos, `${s.entity} has no field ${a.name}${didYouMean(a.name, ent.fields.map((f: any) => f.name))}`);
        }
        for (const f of ent.fields) if (!given.has(f.name) && !f.default && !(f.type.kind === "named" && f.type.optional)) err("MISSING_FIELD", s.pos, `create ${s.entity} without required field ${f.name}`);
        if (s.as) sc.vars.set(s.as, { k: "ref", e: s.entity });
        return;
      }
      case "set": { const t = expr(s.target, sc); if (t.k === "ref") fieldOf(t.e, s.name, s.pos); expr(s.value, sc); return; }
      case "delete": expr(s.target, sc); return;
      case "deleteWhere": if (!entities.has(s.entity)) err("UNKNOWN_ENTITY", s.pos, `unknown entity ${s.entity}${didYouMean(s.entity, entities.keys())}`); else expr(s.where, withRow(sc, s.entity)); return;
      case "foreach": {
        // the loop names the row: a name that is also an enum value would mean two things in its where
        if (enumOf.has(s.bind)) err("ROW_NAME_SHADOWS", s.pos, `the loop variable ${s.bind} is also a ${enumOf.get(s.bind)} value: name the row differently (for each ${s.bind}_row in …)`);
        if (!entities.has(s.entity)) { err("UNKNOWN_ENTITY", s.pos, `unknown entity ${s.entity}${didYouMean(s.entity, entities.keys())}`); return; }
        expr(s.where, withRow(sc, s.entity));
        const c = child(sc); c.row = undefined; c.vars.set(s.bind, { k: "ref", e: s.entity }); stmts(s.body, c); return;
      }
      case "foreachList": { const t = expr(s.over, sc); const c = child(sc); c.vars.set(s.bind, t.k === "list" ? t.of : ANY); stmts(s.body, c); return; }
      case "if": expr(s.cond, sc); stmts(s.then, child(sc)); stmts(s.else, child(sc)); return;
      case "emit": emitted.add(s.event); for (const a of s.args) expr(a, sc); return;
      case "sendmail": {
        const keys = Object.keys(s.fields), allowed = ["to", "subject", "text", "unsubscribe"];
        for (const k of keys) if (!allowed.includes(k)) err("MAIL_FIELD", s.pos, `send mail has no ${k}; it takes: ${allowed.join(", ")}`);
        for (const k of ["to", "subject", "text"]) if (!keys.includes(k)) err("MAIL_FIELD", s.pos, `send mail needs ${k}`);
        if (s.fields.to) { const t = expr(s.fields.to, sc); if (t.k === "scalar" && !["Email", "Text"].includes(t.s)) err("MAIL_TO", s.pos, `send mail's to is an Email, not ${t.s}`); }
        // what a message says leaves the app: no private field in it
        for (const k of ["subject", "text", "unsubscribe"]) if (s.fields[k]) expr(s.fields[k], { ...sc, noPrivate: `send mail's ${k}` });
        return;
      }
    }
  }

  const paramScope = (ps: any[], extra: Record<string, T> = {}): Scope => {
    const vars = new Map<string, T>(Object.entries(extra));
    for (const p of ps) vars.set(p.name, typeOf(p.type));
    return { vars };
  };

  // ---- logic declarations
  // an export: rows of a view (so its requires and the rows' read permission hold), each column
  // a typed expression over the row, no private field in it, and no column twice
  function checkExport(d: any, sc: Scope) {
    const src = d.file.source;
    const v: any = src.kind === "call" ? views.get(src.name) : undefined;
    if (!v) { const dm = src.kind === "call" ? didYouMean(src.name, views.keys()) : ""; err("EXPORT_SOURCE", src.pos ?? d.pos, `export ${d.name} is of a view's rows: ${d.file.format} of <view>(…)${dm || (views.size ? `; the views: ${[...views.keys()].join(", ")}` : "")}`); return; }
    if (!v.rows) { err("EXPORT_SOURCE", d.pos, `export ${d.name}: view ${v.name} gives a value, not rows`); return; }
    expr(src, sc);
    if (d.file.filename) expr(d.file.filename, sc);
    const seen = new Set<string>();
    for (const c of d.file.columns) {
      if (seen.has(c.key)) err("EXPORT_COLUMN", c.pos, `export ${d.name} has column "${c.key}" twice`);
      seen.add(c.key);
      const rs = withRow(sc, v.rows.entity);
      if (d.file.as) rs.vars = new Map([...rs.vars, [d.file.as, { k: "ref", e: v.rows.entity } as T]]);
      expr(c.value, { ...rs, noPrivate: `export ${d.name}` });
    }
    if (!d.file.columns.length) err("EXPORT_COLUMN", d.pos, `export ${d.name} has no columns`);
    // a sitemap's entries: the address (url, an absolute link or a path) and, if it has one, when it last changed
    if (d.file.format === "sitemap" || d.file.format === "sitemap_index") {
      for (const c of d.file.columns) if (c.key !== "url" && c.key !== "changed") err("EXPORT_COLUMN", c.pos, `export ${d.name}: a ${d.file.format}'s columns are url and changed, not "${c.key}"`);
      if (!d.file.columns.some((c: any) => c.key === "url")) err("EXPORT_COLUMN", d.pos, `export ${d.name}: a ${d.file.format} needs a url column (url: url_of(screen(…)))`);
    }
  }
  // a schedule: its rows' time is a Time field of the row, optionally moved by a duration, so the
  // runtime finds due rows with one query; a period's zone is a real one
  function checkSchedule(d: any) {
    if (d.every?.zone) { try { new Intl.DateTimeFormat("en", { timeZone: d.every.zone }); } catch { err("SCHEDULE_ZONE", d.pos, `schedule ${d.name}: unknown time zone "${d.every.zone}" (an IANA name, like "America/New_York")`); } }
    if (d.every?.period) { const ms = durMs(d.every.period); if (ms < 60_000) err("SCHEDULE_PERIOD", d.pos, `schedule ${d.name}: every ${durText(d.every.period)} is too often; the shortest period is Duration.minutes(1)`); }
    if (!d.entity) return;
    const ent: any = entities.get(d.entity);
    if (!ent) { err("UNKNOWN_ENTITY", d.pos, `schedule ${d.name}: unknown entity ${d.entity}${didYouMean(d.entity, entities.keys())}`); return; }
    if (d.where) expr(d.where, { vars: new Map([[d.bind, { k: "ref", e: d.entity } as T]]), row: undefined } as any);
    let a = d.at; let off = 0;
    if (a.kind === "binary" && (a.op === "+" || a.op === "-") && a.right.kind === "duration") { off = durMs(a.right) * (a.op === "-" ? -1 : 1); a = a.left; }
    const field = a.kind === "field" && a.target.kind === "name" && a.target.name === d.bind ? a.name : undefined;
    const f = field && ent.fields.find((x: any) => x.name === field);
    if (!field || !(field === "created" || field === "updated" || (f && f.type.kind === "named" && f.type.name === "Time")))
      err("SCHEDULE_AT", d.at.pos ?? d.pos, `schedule ${d.name}: at takes a Time field of ${d.bind}, optionally plus or minus a duration: at ${d.bind}.send_at, at ${d.bind}.updated + Duration.days(30)`);
    d.atField = field; d.atOffset = off;
  }
  const durText = (x: any) => `Duration.${({ ms: "milliseconds", s: "seconds", min: "minutes", h: "hours", day: "days" } as Record<string, string>)[x.unit]}(${x.amount})`;
  const durMs = (x: any) => x.amount * ({ ms: 1, s: 1000, min: 60_000, h: 3_600_000, day: 86_400_000 } as Record<string, number>)[x.unit];
  // a schedule's body runs with no request: no actor, request values, cookies or rate limits
  function checkScheduledBody(d: any) {
    const bad = (x: any): void => {
      if (!x || typeof x !== "object") return;
      if (Array.isArray(x)) return x.forEach(bad);
      const why = x.kind === "name" && (x.name === "actor" || x.name === "request") ? x.name
        : x.kind === "call" && x.name === "cookie" ? "cookie()" : x.kind === "rate_limit" ? "rate_limit" : "";
      if (why) err("SCHEDULE_CONTEXT", x.pos ?? d.pos, `schedule ${d.scheduled} runs with no request, so it can't use ${why}`);
      for (const [k, v] of Object.entries(x)) if (k !== "pos") bad(v);
    };
    bad(d.body);
    const mails = (x: any): void => { if (!x || typeof x !== "object") return; if (Array.isArray(x)) return x.forEach(mails);
      if (x.kind === "sendmail" && !x.fields.unsubscribe) err("MAIL_UNSUBSCRIBE", x.pos, `schedule ${d.scheduled} sends mail on its own, so the mail needs an unsubscribe link: send mail { …, unsubscribe: url_of(…) }`);
      for (const [k, v] of Object.entries(x)) if (k !== "pos") mails(v); };
    mails(d.body);
  }
  // an extern bound to Go: types the binding can carry, and a pinned import for a module
  const imports = by("import");
  const goType = (t: any) => t.kind === "named" ? GO_TYPES.includes(t.name) : t.kind === "list" && t.of.kind === "named" && t.of.name === "Text";
  function checkGoBinding(d: any) {
    if (d.effect === "TODO") err("GO_EFFECT", d.pos, `extern ${d.name}: choose its effect (lang/cli.ts bind leaves TODO): pure when the same arguments always give the same result and it reads and changes nothing outside the app (not the clock or randomness), fetch when it only reads from outside, otherwise a name for what it does (mail, http, …)`);
    for (const p of d.params) if (p.type.optional || !goType(p.type))
      err("GO_TYPE", p.pos ?? d.pos, `extern ${d.name}: parameter ${p.name} can't be passed to Go; the types a binding takes: ${GO_TYPES.join(", ")}, list of Text (not optional)`);
    if (d.returns && !goType(d.returns)) err("GO_TYPE", d.pos, `extern ${d.name}: its result can't come from Go; the types: ${GO_TYPES.join(", ")}, list of Text, optionally ?`);
    const pkg: string | undefined = d.go.pkg;
    if (pkg && pkg.split("/")[0].includes(".") && ![...imports.values()].some((i: any) => pkg === i.module || pkg.startsWith(i.module + "/")))
      err("GO_IMPORT", d.pos, `extern ${d.name} binds to "${pkg}", which isn't the standard library: add import go "<module>@<version>"`);
  }
  // every type written is one there is: a value type, or a declared entity, data shape or enum
  // (an extern's result names the shape its Go function returns, which the spec doesn't declare)
  const typeNames = [...SCALAR_TYPES, ...entities.keys(), ...enums.keys()];
  const typeRef = (t: any, d: any): void => {
    if (t.kind === "list") return typeRef(t.of, d);
    const n = t.kind === "set" ? t.of : t.name;
    if (t.kind === "set" ? !entities.has(n) : !typeNames.includes(n))
      err("UNKNOWN_TYPE", t.pos ?? d.pos, `unknown type ${n}${OTHER_TYPES[n] ? `; did you mean ${OTHER_TYPES[n]}? (crudspec's name for it${OTHER_TYPES[n] === "Decimal" && /float|double/i.test(n) ? "; an exact number, so money adds up: Decimal places 2" : ""})` : ""}` + (OTHER_TYPES[n] ? "" : `${didYouMean(n, t.kind === "set" ? entities.keys() : typeNames) || (t.kind === "set" ? "; a set is of an entity" : `; the value types are ${SCALAR_TYPES.join(", ")}`)}`));
  };
  const typesIn = (x: any, d: any): void => {
    if (!x || typeof x !== "object") return;
    if (Array.isArray(x)) return x.forEach((y) => typesIn(y, d));
    for (const [k, v] of Object.entries(x) as [string, any][]) {
      // an extern's result: any shape's name, but one a letter or two from a type there is is a slip
      if (k === "returns" && d.kind === "extern") {
        const n = v?.kind === "named" ? v.name : undefined;
        if (n && !typeNames.includes(n) && didYouMean(n, typeNames)) err("UNKNOWN_TYPE", v.pos ?? d.pos, `unknown type ${n}${didYouMean(n, typeNames)} (an extern's result may name its Go shape, but not one this close to a type)`);
        continue;
      }
      if ((k === "type" || k === "returns") && v && typeof v === "object" && (v.kind === "list" || v.kind === "set" || (v.kind === "named" && "optional" in v))) typeRef(v, d);
      else if (k !== "pos") typesIn(v, d);
    }
  };
  for (const d of spec.decls) if (!(d as any).native) { where = `${label(d)}`; typesIn(d, d); }
  // a size (max, min) is text's: on another type it means nothing; and one nothing fits is a slip
  function sizeCheck(f: any, what: string) {
    if (f.max === undefined && f.min === undefined) return;
    const t = f.type?.kind === "named" ? f.type.name : f.type?.kind;
    if (!["Text", "Email", "Url", "Ip", "Password", "RichText"].includes(t)) { err("SIZE_NOT_TEXT", f.pos, `${what} is ${t}: max and min size text (characters), and mean nothing here${t === "Int" ? "; a number's range is checked with require (require n <= 100 else invalid)" : ""}`); return; }
    if (f.max !== undefined && f.max < 1) err("SIZE_IMPOSSIBLE", f.pos, `${what} max ${f.max}: no text but the empty one fits`);
    if (f.max !== undefined && f.min !== undefined && f.min > f.max) err("SIZE_IMPOSSIBLE", f.pos, `${what} min ${f.min} max ${f.max}: no text is both`);
  }
  for (const d of spec.decls) {
    where = `${label(d)}`;
    switch (d.kind) {
      case "extern": if (d.go) checkGoBinding(d); break;
      case "schedule": checkSchedule(d); break;
      case "entity": case "data":
        for (const f of d.fields) sizeCheck(f, `${d.name}.${f.name}`);
        for (const [i, f] of d.fields.entries()) if (d.fields.findIndex((g: any) => g.name === f.name) < i) err("DUPLICATE_FIELD", f.pos ?? d.pos, `${d.name} has two fields named ${f.name}`);
        // a default that doesn't fit the field's size
        for (const f of d.fields) if (f.default?.kind === "lit" && typeof f.default.value === "string" && f.max !== undefined && [...f.default.value].length > f.max)
          err("SIZE_LITERAL", f.default.pos ?? f.pos ?? d.pos, `${d.name}.${f.name}'s default "${f.default.value.slice(0, 20)}" is longer than its max ${f.max}`);
        // every stored field has columns of its own: a collection is rows of an entity, not JSON
        if (d.kind === "entity") for (const f of d.fields) if (f.type.kind === "set" || f.type.kind === "list")
          err("STORED_COLLECTION", f.pos ?? d.pos, `${d.name}.${f.name} is a ${f.type.kind} of ${f.type.of?.name ?? f.type.of}; a stored field holds one value. Keep the collection as rows: an entity with a reference to ${d.name} (and one to each member), or a view over them`);
        for (const f of d.fields) if (f.default) expr(f.default, { vars: new Map(), row: d.name });
        // what a reference does when the row it names is deleted: cascade, restrict, or nullify (an optional one only)
        for (const f of d.fields) if (f.onDelete && !["cascade", "restrict", "nullify"].includes(f.onDelete)) err("ON_DELETE_UNKNOWN", f.pos ?? d.pos, `${d.name}.${f.name}: on delete ${f.onDelete} isn't a rule: cascade, restrict or nullify${didYouMean(f.onDelete, ["cascade", "restrict", "nullify"])}`);
          else if (f.onDelete === "nullify" && !f.type.optional) err("NULLIFY_REQUIRED", f.pos ?? d.pos, `${d.name}.${f.name}: on delete nullify leaves the field none, so its type must be optional (${f.type.name}?)`);
        // a data shape's rows: each names its fields, and has the ones that have no default
        if (d.kind === "data") for (const row of d.rows ?? []) {
          const given = new Set<string>();
          for (const a of row) {
            if (!d.fields.some((f: any) => f.name === a.name)) err("UNKNOWN_FIELD", a.pos, `${d.name} has no field ${a.name}${didYouMean(a.name, d.fields.map((f: any) => f.name))}`);
            else if (given.has(a.name)) err("DUPLICATE_FIELD", a.pos, `${a.name} is given twice`);
            given.add(a.name);
            expr(a.value, { vars: new Map() });
          }
          for (const f of d.fields) if (!given.has(f.name) && !f.default && !(f.type.kind === "named" && f.type.optional))
            err("MISSING_FIELD", row[0]?.pos ?? d.pos, `a ${d.name} row without its required field ${f.name}`);
        }
        for (const inv of d.invariants) expr(inv, { vars: new Map([["self", { k: "ref", e: d.name } as T]]), row: d.name });
        // transitions f { a -> b, c }: the moves an enum field may make (every other value stays put)
        for (const [i, t] of (d.transitions ?? []).entries()) {
          const f = d.fields.find((g: any) => g.name === t.field);
          const values: string[] | undefined = f && f.type.kind === "named" ? enums.get(f.type.name)?.values : undefined;
          if (!f) { err("TRANSITIONS_FIELD", t.pos, `transitions on unknown field ${t.field}${didYouMean(t.field, d.fields.map((g: any) => g.name))}`); continue; }
          if (!values) { err("TRANSITIONS_FIELD", t.pos, `${d.name}.${t.field} is no enum: transitions say which value an enum field may move to from which`); continue; }
          if ((d.transitions as any[]).findIndex((u) => u.field === t.field) < i) err("TRANSITIONS_DUPLICATE", t.pos, `${d.name}.${t.field} has two transitions blocks: put every move in one`);
          const seen = new Set<string>();
          for (const e of t.edges) {
            for (const v of [e.from, ...e.to]) if (!values.includes(v)) err("TRANSITIONS_VALUE", e.pos, `${v} is no value of ${f.type.name}${didYouMean(v, values)}`);
            if (seen.has(e.from)) err("TRANSITIONS_DUPLICATE", e.pos, `${e.from} has two rows in ${d.name}.${t.field}'s transitions: put every move from it in one`);
            seen.add(e.from);
            if (e.to.includes(e.from)) err("TRANSITIONS_SELF", e.pos, `${e.from} -> ${e.from} says nothing: setting a field to the value it has is always allowed`);
          }
        }
        for (const u of d.uniques) for (const c of u) if (!d.fields.some((f: any) => f.name === c)) err("UNKNOWN_FIELD", d.pos, `unique on unknown field ${c}${didYouMean(c, d.fields.map((f: any) => f.name))}`);
        if (d.was && entities.has(d.was)) err("WAS_CONFLICT", d.pos, `${d.name} was ${d.was}, but ${d.was} is still declared`);
        for (const f of d.fields) if (f.was && d.fields.some((g: any) => g.name === f.was)) err("WAS_CONFLICT", f.pos, `${d.name}.${f.name} was ${f.was}, but ${f.was} is still a field`);
        break;
      case "migration": {
        // a data migration changes rows as written: no events, no externs
        stmts(d.body, paramScope([]));
        const walk = (x: any): void => { if (!x || typeof x !== "object") return; if (Array.isArray(x)) return x.forEach(walk);
          if (x.kind === "sendmail") err("MIGRATION_EFFECT", x.pos ?? d.pos, `migration "${d.name}" can't send mail`);
          if (x.kind === "emit" || x.kind === "extern") err("MIGRATION_EFFECT", x.pos ?? d.pos, `migration "${d.name}" can't ${x.kind === "emit" ? "emit events" : "call externs"}`);
          for (const v of Object.values(x)) walk(v); };
        walk(d.body);
        break;
      }
      case "enum":
        for (const [i, v] of d.values.entries()) if (d.values.indexOf(v) < i) err("ENUM_DUPLICATE", d.pos, `enum ${d.name} has ${v} twice`);
        for (const [v, old] of Object.entries(d.renames ?? {})) if (d.values.includes(old)) err("WAS_CONFLICT", d.pos, `${d.name}: ${v} was ${old}, but ${old} is still a value`);
        break;
      case "drop": {
        const ent = entities.get(d.entity);
        if (!d.field && ent) err("DROP_DECLARED", d.pos, `drop entity ${d.entity}, but ${d.entity} is still declared`);
        if (d.field && ent?.fields.some((f: any) => f.name === d.field)) err("DROP_DECLARED", d.pos, `drop ${d.entity}.${d.field}, but the field is still declared`);
        break;
      }
      case "predicate": case "fn": testRows = (d as any).testRows ?? []; expr(d.body, paramScope(d.params)); testRows = []; break;
      case "gate": expr(d.cond, { vars: new Map() }); break;
      // a write policy is the rule of an entity, written with the row called by the entity's name in lower case; its requires are in the actions already (lang/writerule.ts)
      case "writepolicy": if (!entities.has(d.entity)) err("UNKNOWN_ENTITY", d.pos, `unknown entity ${d.entity}${didYouMean(d.entity, entities.keys())}`); else expr(d.cond, paramScope([], { [snake(d.entity)]: { k: "ref", e: d.entity } })); break;
      // policy name: condition else go screen flash "…" (or an outcome): what a screen's `require name` requires
      case "policy": {
        const sc = paramScope([]);
        expr(d.cond, sc);
        if (d.go) uiEl({ kind: "el", name: "go", head: d.go, attrs: {}, children: [], pos: d.pos }, sc);
        if (d.flash) expr(d.flash, sc);
        break;
      }
      // subset S = E where c: c is about a row of E (lang/rules.ts reads S as E where c everywhere)
      case "subset": if (entities.has(d.entity)) expr(d.cond, withRow(paramScope([]), d.entity)); break;
      // a policy for rows of A, B or rows in C is a permission for each entity it covers (lang/rules.ts), checked as one
      case "rowpolicy": if (d.container && (d.covers ?? []).length === 1) warn("ROWS_IN_EMPTY", d.pos, `policy ${d.name} is for rows in ${d.container}, but no other entity's required references lead to a ${d.container}: write for rows of ${d.container}`); break;
      case "permission": if (!entities.has(d.entity)) err("UNKNOWN_ENTITY", d.pos, `unknown entity ${d.entity}${didYouMean(d.entity, entities.keys())}`); else expr(d.cond, paramScope([], { [snake(d.entity)]: { k: "ref", e: d.entity } })); break;
      case "action":
        for (const q of d.params) sizeCheck(q, `${d.name}'s ${q.name}`);
        if ((d as any).scheduled) checkScheduledBody(d);
        for (const g of d.skips) if (!gates.has(g)) err("UNKNOWN_GATE", d.pos, `skip of unknown every-action policy ${g}${didYouMean(g, gates.keys())}`);
        stmts(d.body, paramScope(d.params));
        break;
      case "trigger": {
        const vars: Record<string, T> = {};
        if (d.on.kind !== "event") { if (!entities.has(d.on.entity)) err("UNKNOWN_ENTITY", d.pos, `trigger on unknown entity ${d.on.entity}${didYouMean(d.on.entity, entities.keys())}`); vars[d.bind] = { k: "ref", e: d.on.entity }; vars.old = { k: "ref", e: d.on.entity }; }
        const sc = paramScope([], vars); expr(d.when, sc); stmts(d.body, sc); break;
      }
      case "workflow": for (const st of d.steps) stmts(st.body, { ...paramScope([], { [d.bind]: ANY }), inWorkflow: true }); break;
      case "view": {
        const sc: Scope = { ...paramScope(d.params), inView: true };
        for (const r of d.requires) expr(r.cond, sc);
        if (d.value) expr(d.value, sc);
        if (d.rows) {
          if (!entities.has(d.rows.entity)) err("UNKNOWN_ENTITY", d.pos, `unknown entity ${d.rows.entity}${didYouMean(d.rows.entity, entities.keys())}`);
          else { expr(d.rows.where, withRow(sc, d.rows.entity)); expr(d.rows.order ?? d.order, { ...withRow(sc, d.rows.entity), orderRow: d.rows.entity }); expr(d.rows.limit, sc); if (!permissions.has(d.rows.entity)) err("VIEW_WITHOUT_PERMISSION", d.pos, `${d.name} returns ${d.rows.entity} rows, which have no read permission`); }
        }
        expr(d.limit, sc); expr(d.window?.unless, sc); expr(d.around?.at, sc);
        if (d.window && d.window.size < 1) err("WINDOW_EMPTY", d.pos, `page ${d.window.size} ${d.window.end}: the view shows no rows; a window is how many it shows (1 or more)`);
        if (d.around && d.around.size < 1) err("WINDOW_EMPTY", d.pos, `page ${d.around.size} around …: the view shows no rows around it`);
        // sortable a, b: fields of the rows' own, chosen by a sort parameter the view declares
        if (d.sortable) {
          const p = (d.params ?? []).find((x: any) => x.name === "sort");
          if (!d.rows) err("SORTABLE", d.pos, `view ${d.name} gives a value, not rows, so there is nothing to sort`);
          else if (!p || !(p.type?.kind === "named" && p.type.name === "Text" && p.type.optional)) err("SORTABLE", d.pos, `view ${d.name} is sortable, so it says how in a parameter: sort: Text? ("title" for title A to Z, "-title" for Z to A)`);
          const e: any = d.rows ? entities.get(d.rows.entity) : undefined;
          for (const col of d.sortable) {
            const f = e?.fields?.find((x: any) => x.name === col);
            if (e && !f) err("SORTABLE", d.pos, `view ${d.name} sorts by ${col}, which ${d.rows.entity} hasn't${didYouMean(col, (e.fields ?? []).map((x: any) => x.name))}`);
            else if (f && f.type?.kind === "named" && ["RichText", "File", "Json", "Password"].includes(f.type.name)) err("SORTABLE", d.pos, `view ${d.name} sorts by ${col}, a ${f.type.name}, which has no order`);
          }
          if (new Set(d.sortable).size !== d.sortable.length) err("SORTABLE", d.pos, `view ${d.name} names a field twice in sortable`);
        }
        break;
      }
      case "channel": {
        const sc = paramScope(d.params); expr(d.requires, sc);
        for (const key of ["open", "close"]) if (d[key]) targetAction(d[key], sc);
        if (d.every) targetAction(d.every.target, sc);
        if (d.every?.interval?.kind === "duration" && d.every.interval.amount <= 0) err("CHANNEL_EVERY", d.pos, `channel ${d.name}: every ${durText(d.every.interval)} is no interval; the page calls it this often (every Duration.seconds(50))`);
        break;
      }
      case "signal": {
        const sc = paramScope(d.params); expr(d.to, sc); expr(d.requires, sc);
        // what a page sends with it, by type: carries { action: Text }. The runtime adds who sent
        // it, so a page can't say it's someone else; a page sends only Text, Int and Bool
        for (const [k, v] of Object.entries(d.carries?.fields ?? {}) as [string, any][]) {
          if (v.kind !== "name") { err("SIGNAL_CARRIES", v.pos ?? d.pos, `signal ${d.name} carries ${k}: write its type (Text, Int or Bool)`); continue; }
          const typeNames = [...SCALAR_TYPES, ...entities.keys(), ...enums.keys()];
          if (!typeNames.includes(v.name)) err("UNKNOWN_TYPE", v.pos ?? d.pos, `unknown type ${v.name}${didYouMean(v.name, ["Text", "Int", "Bool"]) || "; a signal carries Text, Int and Bool"}`);
          else if (!["Text", "Int", "Bool"].includes(v.name)) err("SIGNAL_CARRIES", v.pos ?? d.pos, `signal ${d.name} carries ${k}: ${v.name}, but a page sends only Text, Int and Bool${["user", "user_id", "sender", "name", "from"].includes(k) ? "; who sent it the runtime adds itself (from: its id and name)" : ""}`);
          else if (["user_id", "sender", "from", "sender_id", "actor"].includes(k)) warn("SIGNAL_CARRIES", v.pos ?? d.pos, `signal ${d.name} carries ${k}, which the sending page could make up: the runtime adds who sent it itself (from: its id and name)`);
        }
        // an indicator sends action "start" and "stop"
        if (indicated.has(d.name) && (d.carries?.fields?.action as any)?.name !== "Text") {
          const near = Object.entries(d.carries?.fields ?? {}).find(([k]) => didYouMean(k, ["action"])) as [string, any] | undefined;
          err("SIGNAL_CARRIES", near?.[1]?.pos ?? d.pos, `signal ${d.name} is shown as an indicator, which sends action "start" and "stop": it carries { action: Text }${near ? `; ${near[0]}: did you mean action?` : ""}`);
        }
        break;
      }
      case "identity": {
        const ent = entities.get(d.entity);
        if (!ent) { err("UNKNOWN_ENTITY", d.pos, `identity ${d.name}: unknown entity ${d.entity}${didYouMean(d.entity, entities.keys())}`); break; }
        if (d.field) fieldOf(d.entity, d.field, d.pos);
        // a key's format names the fields it joins: "{id}-{bot_token}"
        if (d.format?.kind === "lit") for (const m of String(d.format.value).matchAll(/\{(\w+)\}/g)) fieldOf(d.entity, m[1], d.format.pos ?? d.pos);
        expr(d.where, withRow(paramScope([]), d.entity));
        break;
      }
      case "api": {
        // the caller comes from the address: a parameter identity, named in the route
        const idd = d.identity ? spec.decls.find((x) => x.kind === "identity" && x.name === d.identity) as any : undefined;
        if (d.identity && !idd) err("UNKNOWN_NAME", d.pos, `api ${d.name}: unknown identity ${d.identity}`);
        else if (idd && idd.source !== "param") err("API_IDENTITY", d.pos, `api ${d.name}: identity ${d.identity} comes from a ${idd.source}, but an API's caller comes from its address: use a parameter identity (identity key: Bot from param key), or leave identity out for calls that are anyone's`);
        for (const r of d.routes) {
          // path parameters take the types of the target's parameters with the same names
          const target = actions.get(r.target.name) ?? views.get(r.target.name);
          const pathNames = [...`${d.route}/${r.path}`.matchAll(/:(\w+)/g)].map((m) => m[1]);
          for (const m of `${d.route}/${r.path}`.matchAll(/[{<[](\w+)[}>\]]/g)) err("ROUTE_PARAM", r.pos, `api ${d.name}'s address ${d.route}/${r.path}: a parameter in an address is written :${m[1]}, not ${m[0]}`);
          const sc: Scope = { ...paramScope([], Object.fromEntries(pathNames.map((n) => { const p = target?.params.find((x: any) => x.name === n); return [n, p ? typeOf(p.type) : ANY]; }))), api: true };
          if (actions.has(r.target.name)) targetAction(r.target, sc);
          else if (views.has(r.target.name)) { for (const a of [...r.target.args, ...Object.values(r.target.named)]) expr(a as Expr, sc); checkArgs(views.get(r.target.name)!, r.target, "view"); }
          else err("UNKNOWN_TARGET", r.pos, `api route calls unknown action or view ${r.target.name}${didYouMean(r.target.name, [...actions.keys(), ...views.keys()])}`);
          if (target?.noPeople) err("PEOPLE_NO_OFFERED", r.pos, `${r.target.name} says callers api: only agents call it, so no API route offers it`);
          if (r.json && !fns.has(r.json)) err("UNKNOWN_FUNCTION", r.pos, `unknown JSON shape ${r.json}${didYouMean(r.json, fns.keys())}`);
          if (r.text && (r.json || (views.has(r.target.name) && !(views.get(r.target.name) as any).value))) err("API_TEXT", r.pos, `${r.target.name}: as text sends one value as plain text: a view with value …, or an action's result, and not as json too`);
          if (r.location) expr(r.location, sc);
          if (r.headers) expr(r.headers, sc);
        }
        break;
      }
    }
  }
  for (const w of spec.decls.filter((d) => d.kind === "workflow")) if (!emitted.has(w.event)) { where = w.name; warn("WORKFLOW_NEVER_RUNS", w.pos, `nothing emits ${w.event}`); }

  function targetAction(t: any, sc: Scope): Decl | undefined {
    const a = actions.get(t.name);
    if (!a) { err("UNKNOWN_ACTION", t.pos?.line ?? 0, `unknown action ${t.name}${didYouMean(t.name, actions.keys())}`); return; }
    referencedActions.add(t.name);
    for (const x of [...(t.args ?? []), ...Object.values(t.named ?? {})]) expr(x as Expr, sc);
    checkArgs(a, t, "action");
    return a;
  }

  // ---- UI
  function ui(els: El[], sc: Scope, form?: { action: Decl; given: Set<string> }) {
    const usc = sc.ui ? sc : { ...sc, ui: true };   // what a screen shows: a person sees it
    for (const el of els) uiEl(el, usc, form);
  }
  // an element's behaviors (lang/behaviors.ts): known actions, their targets refs the spec
  // declares, their values checked as any expression is
  const refs = declaredRefs(spec.decls);
  // the app's elements (element my-tag(…) from "my-tag.js"): what an attribute may carry
  const declaredElements = new Map<string, Decl>(spec.decls.filter((d) => d.kind === "element").map((d) => [d.name, d]));
  for (const d of declaredElements.values()) {
    where = `element ${d.name}`;
    if (!/^[\w./-]+\.m?js$/.test(d.script) || d.script.includes("..")) err("ELEMENT_SCRIPT", d.pos, `element ${d.name}'s script is a .js file beside the spec: from "${d.name}.js"`);
    for (const p of d.params) {
      const t = p.type;
      const ok = t?.kind === "named" && (["Text", "Url", "Email", "Int", "Bool"].includes(t.name) || enums.has(t.name));
      if (!ok) err("ELEMENT_PARAM_TYPE", d.pos, `element ${d.name}'s ${p.name}: an attribute carries Text, Url, Email, Int, Bool or an enum value, not ${t?.name ?? t?.kind}`);
    }
  }
  function behaviors(el: El, sc: Scope) {
    const named = Object.keys(el.attrs).filter((a) => isBehavior(a) || a === "ref");
    if (!named.length) return;
    const at = (p: any) => p ?? el.pos;
    // (on another built-in, the parser refuses them: UI_ATTR)
    const BEHAVING_FIELDS = new Set(["text", "textarea", "code", "richtext", "password", "email", "url", "number", "time", "datetime", "date"]);
    if (el.name === "field" && !BEHAVING_FIELDS.has(el.head?.kind ?? "text")) err("BEHAVIOR_FIELD_KIND", el.pos, `a ${el.head?.kind} field takes no cs:ref or behaviors; they go on fields people type in (${[...BEHAVING_FIELDS].join(", ")})`);
    const known = (t: Target | undefined) => { if (t && !refs.has(t.ref)) err("BEHAVIOR_REF_UNKNOWN", at(t.pos), `no element has cs:ref=${t.ref}${didYouMean(t.ref, refs) || (refs.size ? `; the refs: ${[...refs].join(", ")}` : "; name one with cs:ref=" + t.ref)}`); };
    for (const [a, v] of Object.entries(el.attrs)) {
      if (a === "ref" || !isBehavior(a)) continue;
      if (isBinding(a)) { const b = bindingTarget(a, v); for (const p of b.problems) err(p.code, at(p.pos), p.message); known(b.target); continue; }
      const { steps, problems } = stepsOf(a, v);
      for (const p of problems) err(p.code, at(p.pos), p.message);
      for (const st of steps) { known(st.target); if (st.value) expr(st.value, sc); }
    }
  }
  function uiEl(el: El, sc: Scope, form?: { action: Decl; given: Set<string> }) {
    // a user's <Fill> is written out where the component is used (parser.ts): one left is between no component's tags
    if (el.name === "fill") { err("UI_FILL", el.pos, "<Fill> belongs between a component's tags, to fill one of its <Slot name=…>s, or at the top of a screen, to fill the page's main, nav, footer or sidebar"); return; }
    for (const [k, v] of Object.entries(el.attrs)) if (v !== true && k !== "as" && k !== "ref" && !isBehavior(k)) expr(v as Expr, sc);
    behaviors(el, sc);
    const h = el.head;
    if ((el as any).plain) {
      // text that reads as code written without its braces: shown as text, not run
      const parts: Expr[] = h.kind === "interp" ? h.parts : [h];
      const first = parts[0]?.kind === "lit" ? String(parts[0].value) : "";
      if (/^\s*(let \w+ =|for each \w+ in )/.test(first) || (/^\s*(if|match) \S/.test(first) && parts.length > 1))
        warn("UI_TEXT_CODE", el.pos, `"${first.trim().slice(0, 30)}…" shows as text: code among elements goes in braces, {${first.trim().split(" ")[0]} …}`);
    }
    // a block that is only a quoted string shows its quotes
    for (const block of el.name === "if" || el.name === "each" ? [el.children, el.else ?? []] : [])
      if (block.length === 1 && (block[0] as any).plain && block[0].head.kind === "lit" && /^".*"$/.test(String(block[0].head.value).trim()))
        warn("UI_TEXT_QUOTED", block[0].pos, `${String(block[0].head.value).trim()} shows with its quotes: in a block, text is written as it shows (${String(block[0].head.value).trim().slice(1, -1)}), or as {${String(block[0].head.value).trim()}}`);
    switch (el.name) {
      case "time": {
        const as = el.attrs.as as any;
        if (as && !(as.kind === "name" && ["date", "time"].includes(as.name)))
          err("UI_ATTR_VALUE", as.pos ?? el.pos, `<Time as=…> is {date} or {time}${as.kind === "name" ? `, not ${as.name}${didYouMean(as.name, ["date", "time"])}` : ""}`);
        if (h) expr(h, sc); break;
      }
      case "text": case "rich_text": case "markdown": case "image": case "icon": case "avatar": case "avatars": case "field_display": case "title": case "description": case "canonical": case "robots": case "status": case "share_image":
        if (h) expr(h, sc); break;
      // <History>{row}</History>: the row's entity keeps its changes (entity … { history })
      case "history": {
        const t = h ? expr(h, sc) : ANY;
        if (t.k === "ref" && !(entities.get(t.e) as any)?.history) err("HISTORY_NOT_KEPT", el.pos, `<History> of a ${t.e}: ${t.e} doesn't keep its changes; say history in it (entity ${t.e} { … history })`);
        break;
      }
      case "let": sc.vars.set(h.name, expr(h.value, sc)); return;
      case "if": expr(h, sc); ui(el.children, child(sc), form); if (el.else) ui(el.else, child(sc), form); return;
      case "each": { const t = expr(h.over, sc); const c = child(sc); c.vars.set(h.bind, t.k === "list" ? t.of : ANY); ui(el.children, c, form); return; }
      case "list": {
        const c = child(sc);
        let rowEntity: string | undefined;
        if (h.source.kind === "query") {
          if (!entities.has(h.source.entity)) err("UNKNOWN_ENTITY", el.pos, `unknown entity ${h.source.entity}${didYouMean(h.source.entity, entities.keys())}`);
          else { rowEntity = h.source.entity; expr(h.source.where, withRow(sc, rowEntity)); expr(h.source.order, { ...withRow(sc, rowEntity), orderRow: rowEntity }); }
        } else {
          const v = views.get(h.source.name);
          if (!v) err("UNKNOWN_VIEW", el.pos, `list of unknown view ${h.source.name ?? "(not a view)"}${didYouMean(h.source.name ?? "", views.keys())}`);
          else { if (v.noPeople) err("PEOPLE_NO_OFFERED", el.pos, `view ${h.source.name} says callers api: only agents call it, so no screen shows it`); checkArgs(v, h.source, "view"); for (const a of [...h.source.args, ...Object.values(h.source.named)]) expr(a as Expr, sc); rowEntity = v.rows?.entity; }
        }
        if (rowEntity && !permissions.has(rowEntity)) err("SCREEN_SHOWS_UNPERMITTED", el.pos, `a list shows ${rowEntity} rows, which have no read permission`);
        // agents call the views, so what a list keeps or orders on its own, they never get
        if (agentsCall && !(h.source.kind !== "query" && views.get(h.source.name)?.noAgents)) {
          if (h.source.kind === "query")
            warn("UI_ROWS_SCREEN_ONLY", el.pos, `<List of={${h.source.entity} where ${showExpr(h.source.where)}}> is a query only ${where} runs, so agents can't get these rows: declare a view for it and list of={view(…)}`);
          else if (h.where || h.order || h.desc)
            warn("UI_ROWS_SCREEN_ONLY", (h.where ?? h.order)?.pos ?? el.pos, `<List of={${h.source.name}(…)} ${h.where ? `where={${showExpr(h.where)}}` : h.order ? `order={${showExpr(h.order)}}` : "desc"}> ${h.where ? "keeps some of" : "reorders"} view ${h.source.name}'s rows in ${where} only, so agents calling ${h.source.name} get ${h.where ? "all of them" : "its own order"}: move it into the view (a parameter, if it varies)`);
        }
        c.vars.set(h.bind, rowEntity ? { k: "ref", e: rowEntity } : ANY);
        expr(h.where, c); expr(h.order, c);
        ui(el.children, c, form); return;
      }
      case "use": {
        const comp = components.get(h.name);
        if (!comp) err("UNKNOWN_COMPONENT", el.pos, `unknown component ${h.name}${didYouMean(h.name, components.keys())}`);
        else if (h.args.length !== comp.params.length) err("ARITY", el.pos, `component ${h.name} takes ${comp.params.length} arguments, given ${h.args.length}`);
        for (const a of h.args) expr(a, sc); return;
      }
      case "widget":
        if (!WIDGETS.has(h.name)) err("UNKNOWN_WIDGET", el.pos, `unknown widget ${h.name}${didYouMean(h.name, [...WIDGETS]) || `; the runtime's are ${[...WIDGETS].join(", ")}`} (for your own, give elements behaviors or declare an element: lang/docs/ui.md)`);
        for (const a of [...h.args, ...Object.values(h.named)]) expr(a as Expr, sc); break;
      case "channel": if (!channels.has(h.name)) err("UNKNOWN_CHANNEL", el.pos, `unknown channel ${h.name}${didYouMean(h.name, channels.keys())}`); for (const a of h.args) expr(a, sc); break;
      case "signal": if (!signals.has(h.name)) err("UNKNOWN_SIGNAL", el.pos, `unknown signal ${h.name}${didYouMean(h.name, signals.keys())}`); for (const a of h.args) expr(a, sc); break;
      case "link": case "go": {
        if (h.kind === "url") {
          expr(h.value, sc);
          // the text it starts with, as written
          const lead = (x: any): string | undefined => x?.kind === "lit" && typeof x.value === "string" ? x.value : x?.kind === "binary" && x.op === "+" ? lead(x.left) : undefined;
          const path = lead(h.value);
          if (path?.startsWith("/") && !path.startsWith("//")) {
            const ps = path.split("?")[0].split("/").filter((x) => x !== "");
            const whole = h.value.kind === "lit";
            const served = [...screens.values()].some((d) => d.route && ((r) => (whole ? r.length === ps.length : r.length >= ps.length) && ps.every((t, k) => r[k].startsWith(":") || r[k] === t || (!whole && k === ps.length - 1)))(String(d.route).split("/").filter((x) => x !== "")));
            const runtimePage = ["/_agents", "/_agents/all", "/llms.txt"].includes(path.split("?")[0]) || spec.decls.some((x: any) => x.kind === "sign_in_provider" && path.split("?")[0] === `/_sign_in/${x.name}`);   // the runtime serves these: no screen to link to
            if (runtimePage) { /* the runtime serves it */ }
            else if (whole && !served && !path.startsWith("/_")) err("HREF_INTERNAL", el.pos, `${el.name} href "${path}" is no screen's address`);
            else warn("HREF_INTERNAL", el.pos, `${el.name} href to ${path}… inside the app: link to the screen instead (to={screen(…)}), so the compiler checks it`);
          }
        }
        else if (!(h.bare && AMBIENT.has(h.name))) {
          const s = screens.get(h.name);
          if (!s) err("UNKNOWN_SCREEN", el.pos, `${el.name} to unknown screen ${h.name}${didYouMean(h.name, [...screens.keys(), "back", "home"])}`);
          else { checkArgs(s, h, "screen"); for (const a of [...h.args, ...Object.values(h.named)]) expr(a as Expr, sc); }
        }
        break;
      }
      case "button": {
        const a = targetAction(h, sc);
        if (a) {
          const given = new Set<string>([...a.params.slice(0, h.args.length).map((p: any) => p.name), ...Object.keys(h.named)]);
          for (const p of a.params) if (!given.has(p.name) && !(p.type.kind === "named" && p.type.optional)) err("MISSING_INPUT", el.pos, `button calls ${a.name} without its parameter ${p.name}`);
        }
        break;
      }
      case "form": {
        // <Form to={screen}>: a form that navigates. Its fields are the screen's parameters, sent in the address's query (a GET)
        if (!actions.has(h.name) && screens.has(h.name)) {
          const scr: any = screens.get(h.name);
          for (const x of [...(h.args ?? []), ...Object.values(h.named ?? {})]) expr(x as Expr, sc);
          if ((h.args ?? []).length > scr.params.length) err("LINK_ARGS", el.pos, `a form to ${h.name} gives ${h.args.length} arguments, and it takes ${scr.params.length}`);
          const inRoute = new Set<string>([...String(scr.route).matchAll(/:(\w+)/g)].map((m) => m[1]));
          const given = new Set<string>([...scr.params.slice(0, h.args.length).map((p: any) => p.name), ...Object.keys(h.named)]);
          for (const g of given) if (!inRoute.has(g)) err("FORM_TO_ARGUMENT", el.pos, `<Form to={${h.name}(…)}> gives ${g}, which is not part of the screen's address (${scr.route}): only an address part can be fixed in the call; the form's fields fill the others`);
          const supported = new Set(["Text", "Int", "Bool", "Email", "Url", "Ip"]);
          for (const p of scr.params) {
            if (given.has(p.name)) continue;
            if (inRoute.has(p.name)) err("FORM_TO_ROUTE", el.pos, `${p.name} is part of ${h.name}'s address (${scr.route}), so a form can't fill it: give it in the call, or take it out of the route so that it travels in the query`);
            const t = p.type;
            if (t.kind !== "named" || !(supported.has(t.name) || entities.has(t.name) || enums.has(t.name))) err("FORM_TO_TYPE", el.pos, `${h.name}'s ${p.name} can't come from a form's field: a form that navigates fills text, numbers, yes/no, choices and references`);
          }
          for (const c of el.children) if (c.name === "on") err("FORM_TO_ON", c.pos, "a form that navigates has no outcomes: it goes to the screen. <On> belongs to a form that runs an action");
          const c = child(sc);
          ui(el.children, c, { action: { name: h.name, params: scr.params } as any, given });
          for (const p of scr.params) if (!given.has(p.name) && !inRoute.has(p.name) && !(p.type.kind === "named" && p.type.optional)) err("MISSING_INPUT", el.pos, `form for ${h.name} has no field for its parameter ${p.name}`);
          return;
        }
        const a = targetAction(h, sc);
        if (a) {
          const given = new Set<string>([...a.params.slice(0, h.args.length).map((p: any) => p.name), ...Object.keys(h.named)]);
          const f = { action: a, given };
          const c = child(sc); c.vars.set("result", ANY);
          ui(el.children, c, f);
          for (const p of a.params) if (!given.has(p.name) && !(p.type.kind === "named" && p.type.optional)) err("MISSING_INPUT", el.pos, `form for ${a.name} has no field for its parameter ${p.name}`);
          return;
        }
        // an unknown action (its error said): still a form, whose fields aren't checked against it
        ui(el.children, child(sc), { action: { name: h.name, params: [], unknown: true } as any, given: new Set() }); return;
      }
      // plain HTML: nothing that could run script; inside a <Form>, a control's name is one of
      // the action's parameters, and fills it
      case "html": {
        const tag: string = h.tag;
        // a built-in's attribute on plain HTML: the old lowercase built-in, likely (<link to={…}>)
        const builtinAttr = Object.keys(el.attrs).find((a) => ["to", "of", "call"].includes(a) || (a === "action" && el.attrs[a] !== true && (el.attrs[a] as Expr).kind !== "lit"));
        if (builtinAttr) err("UI_HTML_BUILTIN", el.pos, `<${tag} ${builtinAttr}=…> is plain HTML, where ${builtinAttr} means nothing: ${TAG_OF[tag] ? `the built-in is <${TAG_OF[tag]}>` : "built-in elements start with a capital (<Link>, <Button>, <Form>, <List>)"}`);
        if (tag === "script") err("UI_HTML_SCRIPT", el.pos, `<script>: a page's script comes from the runtime: its behaviors (cs:click={…}, …) and the app's declared elements`);
        // an element and attributes HTML has (lang/std/html.crud); a tag with a hyphen is a web
        // component's, whatever it takes. A warning: HTML grows
        const known = HTML_ELEMENTS.get(tag), SVG = new Set(["svg", "g", "path", "circle", "rect", "line", "polyline", "polygon", "ellipse"]);
        if (!tag.includes("-") && tag !== "script" && tag !== "slot") {
          if (!known) err("UI_HTML_UNKNOWN", el.pos, `<${tag}> is no HTML element${didYouMean(tag, HTML_ELEMENTS.keys()) || (TAG_OF[tag] ? "" : "; a web component's tag has a hyphen (<my-widget>)")}`);
          else for (const an of Object.keys(el.attrs)) {
            if (an in HTML_COMMON || an in known.attrs || /^(data|aria)-/.test(an) || /^on/i.test(an) || an === "srcdoc" || (SVG.has(tag) && an.includes("-")) || an === "ref" || isBehavior(an)) continue;
            // a behavior's name misspelled (key_esc, dbl_click): one of the runtime's, likely
            if (/^(key_|blur|dbl|hidden_)/.test(an) || ["onclick_", "clicked", "show", "appear"].includes(an) || (an !== "ref" && didYouMean(an, [...BEHAVIOR_ATTRS, "ref"]) && !didYouMean(an, [...Object.keys(known.attrs), ...Object.keys(HTML_COMMON)]))) { err("BEHAVIOR_UNKNOWN", h.attrPos?.[an] ?? el.pos, `<${tag} ${an}>: no behavior ${an}${didYouMean(an, [...BEHAVIOR_ATTRS, "ref"]) || `; the behaviors: ${BEHAVIOR_ATTRS.join(", ")}`} (written with cs:, as cs:click={…})`); continue; }
            err("UI_HTML_ATTR_UNKNOWN", h.attrPos?.[an] ?? el.pos, `<${tag} ${an}>: HTML's <${tag}> has no attribute ${an}${REACT_ATTRS[an] ? `; did you mean ${REACT_ATTRS[an]}? (React's ${an})` : didYouMean(an, [...Object.keys(known.attrs), ...Object.keys(HTML_COMMON)])}`);
          }
        }
        // a declared element (element my-tag(…) from "…"): its attributes are its parameters
        const decl = declaredElements.get(tag);
        if (decl) {
          const given = Object.keys(el.attrs);
          for (const an of given) {
            if (an === "if" || an === "ref" || isBehavior(an) || an in HTML_COMMON || /^(data|aria)-/.test(an) || decl.params.some((p: any) => p.name === an)) continue;
            err("ELEMENT_ATTR_UNKNOWN", h.attrPos?.[an] ?? el.pos, `<${tag}> has no attribute ${an}${didYouMean(an, decl.params.map((p: any) => p.name)) || (decl.params.length ? `; it takes ${decl.params.map((p: any) => p.name).join(", ")}` : "; it takes none")}`);
          }
          for (const p of decl.params) if (!p.type?.optional && !given.includes(p.name)) err("ELEMENT_ATTR_MISSING", el.pos, `<${tag}> needs ${p.name}={…} (element ${tag} declares it)`);
        }
        if (tag === "form") err("UI_HTML_FORM", el.pos, `a plain <form> can't run an action (the runtime signs a <Form>'s): use <Form action={…}>`);
        for (const [an, v] of Object.entries(el.attrs)) {
          const value = v === true ? undefined : (v as Expr);
          if (/^on/i.test(an)) err("UI_HTML_HANDLER", el.pos, `<${tag} ${an}>: a page's script comes from the runtime, not attributes: a behavior (cs:${an.replace(/^on/i, "").toLowerCase()}={…}, lang/docs/ui.md) or a declared element`);
          if (an === "srcdoc") err("UI_HTML_HANDLER", el.pos, `<${tag} srcdoc>: a document written into a page could run script`);
          if (an === "style" && value && value.kind !== "lit") err("UI_HTML_STYLE", el.pos, `<${tag} style={…}>: a style is written as it is; for one that varies, use class={…}`);
          if (value?.kind === "lit" && ["href", "src", "action", "formaction", "poster", "cite", "data", "srcset"].includes(an) && /^\s*(javascript|vbscript|data):/i.test(String(value.value)) && !(an === "src" && tag === "img" && /^\s*data:image\/(?!svg)/i.test(String(value.value))))
            err("UI_HTML_URL", el.pos, `<${tag} ${an}="${String(value.value).slice(0, 20)}…">: only relative, http(s), mailto and tel addresses (and data: images in an <img>)`);
        }
        const nm = el.attrs.name;
        if (form && !(form.action as any).unknown && ["input", "select", "textarea"].includes(tag) && nm && nm !== true && (nm as Expr).kind === "lit") {
          // name="x[]": each box checked is one of the set x (a set of rows, picked one box per row)
          const raw = String((nm as Expr).value), many = raw.endsWith("[]"), n = many ? raw.slice(0, -2) : raw;
          const param: any = form.action.params.find((p: any) => p.name === n);
          if (!param || (many && param.type.kind !== "set")) err("FIELD_NOT_A_PARAMETER", el.pos, `${form.action.name} has no parameter ${raw}${many && param ? ` that is a set (${n}[] gives one value a box)` : ""}`);
          else form.given.add(n);
        }
        break;
      }
      case "field": {
        if (!form) { err("FIELD_OUTSIDE_FORM", el.pos, `field ${h.name} outside a form`); break; }
        if ((form.action as any).unknown) break;
        const param = form.action.params.find((p: any) => p.name === h.name);
        if (!param) err("FIELD_NOT_A_PARAMETER", el.pos, `${form.action.name} has no parameter ${h.name}`);
        else {
          // the field's kind must fit the parameter's type
          const isSetParam = param.type.kind === "set";
          const isRowParam = param.type.kind === "named" && entities.has(param.type.name);
          if (h.kind === "users" && !isSetParam) err("FIELD_KIND_MISMATCH", el.pos, `field ${h.name} is a multi-select (users), but ${form.action.name}.${h.name} is not a set`);
          if (isSetParam && h.kind !== "users" && h.kind !== "hidden") err("FIELD_KIND_MISMATCH", el.pos, `${form.action.name}.${h.name} is a set; use a users field`);
          if (h.kind === "select" && !isRowParam) err("FIELD_KIND_MISMATCH", el.pos, `field ${h.name} is a select, but ${form.action.name}.${h.name} is not a row`);
          const isChoiceParam = param.type.kind === "named" && (enums.has(param.type.name) || param.type.name === "Bool");
          if (h.kind === "choice" && !isChoiceParam) err("FIELD_KIND_MISMATCH", el.pos, `field ${h.name} is a choice, but ${form.action.name}.${h.name} is neither an enum nor a Bool`);
          if (h.kind === "choice" && !el.attrs.from) err("FIELD_WITHOUT_CHOICES", el.pos, `field ${h.name} needs from [values]`);
          if ((h.kind === "datetime" || h.kind === "date") && !(param.type.kind === "named" && (param.type.name === "Time" || (h.kind === "date" && param.type.name === "Date")))) err("FIELD_KIND_MISMATCH", el.pos, `field ${h.name} is a ${h.kind}, but ${form.action.name}.${h.name} is not a Time`);
          if (h.kind === "checkbox" && !(param.type.kind === "named" && param.type.name === "Bool")) err("FIELD_KIND_MISMATCH", el.pos, `field ${h.name} is a checkbox, but ${form.action.name}.${h.name} is not a Bool`);
          if (h.kind === "number" && !(param.type.kind === "named" && (param.type.name === "Int" || param.type.name === "Decimal"))) err("FIELD_KIND_MISMATCH", el.pos, `field ${h.name} is a number, but ${form.action.name}.${h.name} is neither an Int nor a Decimal`);
          if ((h.kind === "users" || h.kind === "select") && !el.attrs.from && !el.attrs.autocomplete) err("FIELD_WITHOUT_CHOICES", el.pos, `field ${h.name} needs from or autocomplete`);
        }
        form.given.add(h.name);
        break;
      }
      case "on": if (form && !(form.action as any).unknown) sc = { ...sc, input: form.action.params.map((p: any) => p.name) }; for (const r of h.reactions) { if (r.kind === "go") uiEl({ kind: "el", name: "go", head: r.target, attrs: {}, children: [], pos: el.pos }, sc, form); else if (r.value) expr(r.value, { ...sc, vars: new Map([...sc.vars, ["result", ANY]]) }); } break;
      case "slot": break;
    }
    if (el.children.length && !["form", "if", "each", "list"].includes(el.name)) ui(el.children, sc, form);
  }

  for (const d of spec.decls) {
    where = `${label(d)}`;
    if (d.kind === "component") ui(d.body, paramScope(d.params));
    if (d.kind === "layout") {
      ui(d.body, { vars: new Map() });
      // the page's shell is the runtime's (nav, flash, main, footer, sidebar): a layout only names
      // its slots, so anything else in it isn't rendered
      const shell = new Set(["slot", "title", "flash"]), shellTags = new Set(["nav", "main", "footer", "aside"]);
      const stray = (els: El[]): El[] => els.flatMap((x) => (shell.has(x.name) || (x.name === "html" && shellTags.has(x.head.tag)) ? stray(x.children ?? []) : [x]));
      for (const x of stray(d.body)) {
        warn("LAYOUT_NOT_RENDERED", x.pos, `layout ${d.name}: <${x.name === "html" ? x.head.tag : TAG_OF[x.name] ?? x.name}> isn't rendered: the page shell has only nav, flash, main, footer and aside places; put it in a screen's <Fill name=footer> or <Fill name=nav>, or a component the screens use`);
      }
    }
    if (d.kind === "screen" && (d as any).file) { checkExport(d as any, paramScope(d.params)); continue; }
    if (d.kind === "screen") {
      if (!layouts.has(d.layout)) err("UNKNOWN_LAYOUT", d.pos, `unknown layout ${d.layout}${didYouMean(d.layout, layouts.keys())}`);
      if ((d as any).policy && !by("policy").has((d as any).policy)) err("POLICY_UNKNOWN", (d as any).policyPos ?? d.pos, `screen ${d.name} says require ${(d as any).policy}, but there is no policy of that name${didYouMean((d as any).policy, by("policy").keys())}: require public, require signed_in, or a policy (policy ${(d as any).policy}: <condition> else go <screen>)`);
      const sc = paramScope(d.params);
      for (const r of d.requires) { expr(r.cond, sc); if (r.go) uiEl({ kind: "el", name: "go", head: r.go, attrs: {}, children: [], pos: r.pos }, sc); if (r.flash) expr(r.flash, sc); }
      // a screen's parts fill the layout's slots: plain HTML there fills none
      const top = (els: El[]): El[] => els.flatMap((x) => (["if", "each", "let"].includes(x.name) ? top([...(x.children ?? []), ...(x.else ?? [])]) : [x]));
      for (const x of top(d.body)) if (x.name === "html")
        err("UI_HTML_SLOT", x.pos, `<${x.head.tag}> fills no slot: a screen's parts are <Fill name=main>, <Fill name=nav>, <Fill name=footer>, <Fill name=sidebar> and <Title>, with the HTML inside them`);
      // a <Slot> is a place in a layout, or in a component's body (written out at each use); in a screen it is in the wrong place
      const holes = (els: El[]): void => { for (const x of els as any[]) { if (x.name === "slot") err("UI_SLOT", x.pos, `<Slot> in screen ${d.name}: a slot is a place in a layout (for a screen's part) or in a component's body (for what its user writes between its tags)`); holes(x.children ?? []); holes(x.else ?? []); } };
      holes(d.body);
      // at the top of a screen, an {if} only redirects (<Go>): a page-head element in it would be dropped
      const HEAD = ["title", "description", "canonical", "robots", "status", "share_image"];
      const headsIn = (els: El[]): El[] => els.flatMap((x: any) => (HEAD.includes(x.name) ? [x] : x.name === "let" ? [] : headsIn([...(x.children ?? []), ...(x.else ?? [])])));
      for (const x of d.body as any[]) if (x.name === "if") for (const h of headsIn([...(x.children ?? []), ...(x.else ?? [])]))
        err("UI_HEAD_IN_IF", h.pos, `<${h.name[0].toUpperCase() + h.name.slice(1)}> in an {if} at the top of screen ${d.name}: there an {if} only redirects (<Go>). Put the condition in its content instead: <${h.name[0].toUpperCase() + h.name.slice(1)}>{if … { … } else { "" }}</${h.name[0].toUpperCase() + h.name.slice(1)}> (empty writes nothing)`);
      ui(d.body, sc);
    }
    if (d.kind === "theme") {
      for (const v of Object.values(d.props)) expr(v as Expr, { vars: new Map() });
      // what the runtime reads of a theme (gogen/rt: UI.Theme)
      for (const k of Object.keys(d.props)) if (!THEME_PROPS.includes(k)) err("THEME_PROP_UNKNOWN", d.pos, `theme ${d.name} has no ${k}: a theme has ${THEME_PROPS.join(", ")}${didYouMean(k, THEME_PROPS)}`);
      const cl: any = d.props.classes;
      if (cl && cl.kind !== "json") err("THEME_CLASSES", d.pos, "classes takes { kind: \"class\", … }");
      for (const k of Object.keys(cl?.fields ?? {})) if (!THEME_CLASSES.has(k))
        warn("THEME_CLASS_UNKNOWN", d.pos, `nothing reads the theme class ${k}: the runtime reads ${[...THEME_CLASSES].join(", ")}`);
    }
    // an extern without = go is the runtime's (gogen/rt/externs.go): one it doesn't have would
    // do nothing and give none; one it has takes its arguments and gives its result
    if (d.kind === "extern" && !d.go) {
      const rt = RUNTIME_EXTERNS[d.name];
      if (!rt) err("EXTERN_UNKNOWN", d.pos, `the runtime has no extern ${d.name}${didYouMean(d.name, Object.keys(RUNTIME_EXTERNS)) || ` (it has ${Object.keys(RUNTIME_EXTERNS).join(", ")}): write it in Go and declare it = go ${pascal(d.name)}`}`);
      else {
        if (d.params.length !== rt.params) err("EXTERN_SIGNATURE", d.pos, `the runtime's ${d.name} takes ${rt.params} argument${rt.params === 1 ? "" : "s"}, not ${d.params.length}: ${d.name}${rt.example}`);
        const n = d.returns?.kind === "named" ? d.returns.name : undefined;
        if (n !== rt.returns) err("EXTERN_SIGNATURE", d.returns?.pos ?? d.pos, `the runtime's ${d.name} gives ${rt.returns}${n ? `, not ${n}` : ""}: ${d.name}${rt.example}`);
      }
    }
    if (d.kind === "invariant") {
      expr(d.cond, { vars: new Map() });
      // a fact about the data: it reads stored data only, never who asks, the request or the
      // time, in itself or in a function or predicate it calls
      const seen = new Set<string>(), ambient = new Set<string>();
      const walk = (x: any) => {
        if (!x || typeof x !== "object") return;
        if (Array.isArray(x)) { for (const y of x) walk(y); return; }
        if (x.kind === "now") ambient.add("now");
        if (x.kind === "name" && AMBIENT.has(x.name)) ambient.add(x.name);
        if (x.kind === "call" && !seen.has(x.name)) { seen.add(x.name); const f = spec.decls.find((g) => (g.kind === "fn" || g.kind === "predicate") && g.name === x.name); if (f) walk(f.body); }
        for (const [k, v] of Object.entries(x)) if (k !== "pos") walk(v);
      };
      walk(d.cond);
      if (ambient.size) err("INVARIANT_AMBIENT", d.pos, `invariant ${d.name} reads ${[...ambient].join(", ")}: an invariant is a fact about the stored data, true whoever asks and whenever`);
    }
    if (d.kind === "app") {
      // a setting nothing reads is a slip (actr, colour): the app block takes only these (lang/shapes.ts)
      // time_zone "America/New_York": the zone a day is in (today(), date_of(t)); an IANA name
      const tz: any = d.props.time_zone;
      if (tz && (tz.kind !== "lit" || typeof tz.value !== "string" || !(tz.value === "UTC" || (Intl as any).supportedValuesOf("timeZone").includes(tz.value)))) {
        const zones: string[] = (Intl as any).supportedValuesOf("timeZone");
        err("APP_TIME_ZONE", tz.pos ?? d.pos, `time_zone takes a zone's name: time_zone "America/New_York"${tz.kind === "lit" ? didYouMean(String(tz.value), zones) : ""}`);
      }
      for (const k of Object.keys(d.props)) if (!APP_SETTINGS.includes(k)) err("APP_SETTING_UNKNOWN", d.pos, `app ${d.name} has no setting ${k}${didYouMean(k, APP_SETTINGS)}; the settings: ${APP_SETTINGS.join(", ")}`);
      if (actorEntity && !entities.has(actorEntity)) err("UNKNOWN_ENTITY", d.pos, `app actor ${actorEntity} is not an entity${didYouMean(actorEntity, entities.keys())}`);
      for (const k of ["sign_in_screen", "setup_screen"]) { const t = d.props[k]; if (t && !screens.has(t.name)) err("UNKNOWN_SCREEN", d.pos, `app ${k} names unknown screen ${t.name}${didYouMean(t.name, screens.keys())}`); }
      if (d.props.setup_when) expr(d.props.setup_when, { vars: new Map() });
      // the agent interface's settings: conditions read on each call, and limits a minute
      for (const k of ["agents_when", "agents_anonymous", "agent_calls_per_minute", "agent_writes_per_minute"]) if (d.props[k]) expr(d.props[k], { vars: new Map() });
      for (const k of ["agent_calls_per_minute", "agent_writes_per_minute"]) { const v: any = d.props[k]; if (v?.kind === "lit" && !(typeof v.value === "number" && v.value > 0)) err("APP_AGENT_LIMIT", v.pos ?? d.pos, `${k} is a number of calls a minute, more than 0: ${k} 60`); }
      if ((d.props.agents_when || d.props.agents_anonymous || d.props.agent_calls_per_minute) && !spec.decls.some((x) => x.kind === "identity" && (x as any).source === "token")) warn("APP_AGENTS_OFF", d.pos, "the app sets how agents call, but has no agent identity (identity agent: User from token), so there is no agent interface");
      // admin <condition about the actor>: who may use the generated /_admin section (lang/admin.ts)
      if (d.props.admin) {
        if (!actorEntity) err("ADMIN_NO_ACTOR", d.pos, "admin says which actor is an administrator, so the app needs an actor: actor <Entity>");
        expr(d.props.admin, { vars: new Map() });
      }
      // accounts [password_reset, …]: the generated account flows (lang/accounts.ts), and what they need of the app
      if (d.props.accounts) {
        const pl = accountsPlan(spec), at = (d.props.accounts as any).pos ?? d.pos, a = actorEntity ?? "the actor";
        const code = pl && "code" in pl && !("flows" in pl) ? pl.code : "";
        if (code === "ACCOUNTS_FLOW") err("ACCOUNTS_FLOW", at, "accounts lists flows by name: password_reset, password_change, email_verification");
        if (code === "ACCOUNTS_NO_ACTOR") err("ACCOUNTS_NO_ACTOR", at, "accounts are the actor's: the app needs actor <Entity>");
        if (code === "ACCOUNTS_NO_EMAIL") err("ACCOUNTS_NO_EMAIL", at, `accounts find a person by email: ${a} needs an Email field that is a unique key (email: Email, unique (email))`);
        if (code === "ACCOUNTS_NO_PASSWORD") err("ACCOUNTS_NO_PASSWORD", at, `accounts set a password: ${a} needs a Password field`);
        if (code === "ACCOUNTS_NO_SIGN_IN") err("ACCOUNTS_NO_SIGN_IN", at, "accounts send people back to sign in: the app needs sign_in_screen <screen>");
        if (code === "ACCOUNTS_NO_VERIFIED") err("ACCOUNTS_NO_VERIFIED", at, `email_verification marks an address confirmed: ${a} needs email_verified: Bool = false`);
      }
      // languages ["en", "es"]: the spec's own language first, each other under /<lang>/ (lang/translate.ts)
      const ls: any = d.props.languages;
      if (ls) {
        const codes = ls.kind === "listlit" ? ls.items.map((x: any) => (x.kind === "lit" && typeof x.value === "string" ? x.value : null)) : [null];
        if (codes.includes(null) || !codes.length) err("LANGUAGES", ls.pos ?? d.pos, `languages lists the app's languages in quotes, the spec's own first: languages ["en", "es"]`);
        for (const c of codes) if (c !== null && !/^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$/.test(c)) err("LANGUAGES", ls.pos ?? d.pos, `languages: "${c}" isn't a language code ("en", "es", "pt-BR")`);
        if (new Set(codes).size !== codes.length) err("LANGUAGES", ls.pos ?? d.pos, `languages names a language twice`);
        for (const c of codes.slice(1)) for (const s of screens.values() as any) if (c && s.route && (s.route === `/${c}` || String(s.route).startsWith(`/${c}/`))) err("LANGUAGES", ls.pos ?? d.pos, `languages: "${c}" is the address of its pages (/${c}/…), so screen ${s.name}'s route can't start with it`);
      }
      // indexes auto: the app has the indexes its queries want (lang/cost.ts); declared: only the declared ones
      // warnings error: the app holds itself to no warnings (check and verify fail on any)
      const wn: any = d.props.warnings;
      if (wn && !(wn.kind === "name" && wn.name === "error")) err("APP_WARNINGS", wn.pos ?? d.pos, "app warnings takes error: warnings error makes every warning an error, so check and verify fail on any");
      const ix = d.props.indexes;
      if (ix && !(ix.kind === "name" && ["auto", "declared"].includes(ix.name))) err("APP_INDEXES", d.pos, "app indexes takes auto (the indexes the app's queries want, kept in step) or declared (only those the entities declare)");
    }
    // invitations { into M  by p }: invitations by email to a team (lang/invitations.ts)
    if (d.kind === "invitations") {
      const pl = invitationsPlan(spec), x: any = d;
      const code = pl && "code" in pl ? pl.code : "";
      if (code === "INVITATIONS_NO_ACTOR") err("INVITATIONS_NO_ACTOR", d.pos, "invitations are accepted by the actor: the app needs actor <Entity>");
      if (code === "INVITATIONS_INTO") err("INVITATIONS_INTO", d.pos, `invitations into ${x.into}: an accepted invitation makes a ${x.into}, which refers to the actor's entity and to one other (the team), has at most one enum field (the role), and gives every other field a default or lets it be none`);
      if (code === "INVITATIONS_BY") err("INVITATIONS_BY", d.pos, `invitations by ${x.by}: who may invite is a predicate of (the actor, the team): predicate ${x.by}(p: …, team: …) = …`);
      if (code === "INVITATIONS_NO_EMAIL") err("INVITATIONS_NO_EMAIL", d.pos, "an invitation is accepted by the address it went to: the actor's entity needs an Email field that is a unique key");
      if (code === "INVITATIONS_NO_SIGN_IN") err("INVITATIONS_NO_SIGN_IN", d.pos, "an invitation sends a signed-out visitor to sign in: the app needs sign_in_screen <screen>");
      if (code === "INVITATIONS_TAKEN") err("INVITATIONS_TAKEN", d.pos, "invitations makes an entity called Invitation, and the app has one: rename the app's");
    }
    // sign_in_provider google { issuer "…"  then act }: OpenID Connect (gogen/rt/oidc.go)
    if (d.kind === "sign_in_provider") {
      const p: any = d;
      if (!/^[a-z][a-z0-9_]*$/.test(p.name)) err("SIGN_IN_PROVIDER_NAME", d.pos, `sign_in_provider ${p.name}: a provider's name is lowercase letters, digits and _ (it is in /_sign_in/${p.name} and CRUDSPEC_SIGN_IN_${String(p.name).toUpperCase()}_CLIENT_ID)`);
      if (!/^https:\/\/[^\s/]+/.test(p.issuer) && !/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?(\/|$)/.test(p.issuer)) err("SIGN_IN_PROVIDER_ISSUER", d.pos, `sign_in_provider ${p.name}: the issuer is the provider's https address, as its ID tokens name it ("https://accounts.google.com")`);
      if (![...identities.values()].some((x: any) => x.source === "cookie")) err("SIGN_IN_PROVIDER_SESSION", d.pos, `sign_in_provider ${p.name} signs a person in with a session: the app needs a cookie identity (identity login: Login.token from cookie "login")`);
      const act: any = actions.get(p.then);
      if (!act) err("SIGN_IN_PROVIDER_THEN", d.pos, `sign_in_provider ${p.name}: then names no action ${p.then}${didYouMean(p.then, [...actions.keys()])}`);
      else {
        if (!act.internal) err("SIGN_IN_PROVIDER_THEN", act.pos, `${p.then} signs people in for ${p.name}: only the provider's sign-in may call it, so it says callers internal`);
        // the person isn't signed in yet when it runs: the app's "signed in" rules (a policy for every action that reads actor) would refuse it
        const mentionsActor = (x: any): boolean => Array.isArray(x) ? x.some(mentionsActor) : !!x && typeof x === "object" && (x.kind === "actor" || (x.kind === "name" && x.name === "actor") || Object.entries(x).some(([k, v]) => k !== "pos" && mentionsActor(v)));
        for (const g of spec.decls.filter((x: any) => x.kind === "gate" && mentionsActor(x.cond)))
          if (!(act.skips ?? []).includes(g.name)) err("SIGN_IN_PROVIDER_THEN", act.pos, `${p.then} runs before the person is signed in, so the policy ${g.name}, which reads actor, would refuse it: add skip policy ${g.name}`);
        const takes: Record<string, string[]> = { email: ["Email"], name: ["Text"], subject: ["Text"] };
        for (const q of act.params ?? []) {
          const t = q.type?.kind === "named" ? q.type.name : "";
          if (!takes[q.name]) err("SIGN_IN_PROVIDER_THEN", act.pos, `${p.then} is given email (Email?, when the provider vouches for it), name (Text?) and subject (Text, the provider's id for the person), not ${q.name}`);
          else if (!takes[q.name].includes(t)) err("SIGN_IN_PROVIDER_THEN", act.pos, `${p.then}'s ${q.name} is ${takes[q.name][0]}${q.name === "subject" ? "" : "?"}, not ${t || "that"}`);
          else if (q.name !== "subject" && !q.type.optional) err("SIGN_IN_PROVIDER_THEN", act.pos, `${p.then}'s ${q.name} may be none (a provider that doesn't vouch for the email, or gives no name): ${q.name}: ${t}?`);
        }
      }
    }
    if (d.kind === "avatar" || d.kind === "display") {
      if (!entities.has(d.entity)) err("UNKNOWN_ENTITY", d.pos, `${d.kind} for unknown entity ${d.entity}${didYouMean(d.entity, entities.keys())}`);
      else expr(d.value, { vars: new Map(), row: d.entity });
    }
  }

  // Routes: each :name in a screen's address is one of its parameters; and no screen's address is
  // one an earlier screen always takes first (the runtime tries them in the spec's order)
  const routed = [...screens.values()].filter((d) => d.route);
  const segs = (r: string) => r.split("/").filter((x) => x !== "");
  routed.forEach((d, i) => {
    where = `screen ${d.name}`;
    // a parameter as other routers write it: {id}, <id>, [id]
    for (const m of String(d.route).matchAll(/[{<[](\w+)[}>\]]/g)) err("ROUTE_PARAM", d.pos, `screen ${d.name}'s address ${d.route}: a parameter in an address is written :${m[1]}, not ${m[0]}`);
    // :name* is the rest of the address, slashes included: it comes last, and * only after a :name
    if (/:\w+\*./.test(String(d.route)) || String(d.route).replace(/:\w+\*/g, "").includes("*")) err("ROUTE_PARAM", d.pos, `screen ${d.name}'s address ${d.route}: :name* (the rest of the address) is its last part, and * goes only right after a :name`);
    for (const m of String(d.route).matchAll(/:(\w+)/g)) if (!(d.params ?? []).some((p: any) => p.name === m[1])) err("ROUTE_PARAM", d.pos, `screen ${d.name}'s address ${d.route} names :${m[1]}, which isn't one of its parameters`);
    const mine = segs(d.route);
    // an earlier address takes this one's when each of its parts is a parameter or the same; one
    // ending in :name* takes any address as long as its own, or longer
    const first = routed.slice(0, i).find((o) => {
      const theirs = segs(o.route), rest = theirs.length > 0 && /^:\w+\*$/.test(theirs[theirs.length - 1]);
      return (rest ? mine.length >= theirs.length : theirs.length === mine.length) && theirs.every((t, k) => t.startsWith(":") || t === mine[k]);
    });
    if (first) err("ROUTE_SHADOWED", d.pos, `screen ${d.name} (${d.route}) is never reached: screen ${first.name} (${first.route}), earlier, takes every address it does; put ${d.name} first, or change an address`);
  });

  // Translations (lang/translate.ts): each block's language is one of the app's others; each entry
  // keeps its text's {placeholders}; what's missing and what nothing uses are said
  {
    const langs = languagesOf(spec);
    const pieces = translatable([...spec.decls, ...withAccounts(spec, parse), ...withInvitations(spec, parse)]);
    const used = new Set([...pieces.map((p) => p.key), ...RUNTIME_TEXT]);
    const seen = new Map<string, Set<string>>();
    for (const t of spec.decls.filter((x: any) => x.kind === "translations") as any[]) {
      where = `translations "${t.lang}"`;
      if (!langs.length) err("TRANSLATIONS_LANGUAGE", t.pos, `translations "${t.lang}": the app says no languages; say them, the spec's own first: app { languages ["en", "${t.lang}"] }`);
      else if (t.lang === langs[0]) err("TRANSLATIONS_LANGUAGE", t.pos, `translations "${t.lang}": ${t.lang} is the spec's own language, which needs none`);
      else if (!langs.includes(t.lang)) err("TRANSLATIONS_LANGUAGE", t.pos, `translations "${t.lang}": the app's languages are ${langs.join(", ")}${didYouMean(t.lang, langs)}`);
      const keys = seen.get(t.lang) ?? new Set<string>();
      for (const e of t.entries) {
        const k = exprKey(e.key), v = exprKey(e.value);
        if (keys.has(k)) err("TRANSLATION_TWICE", e.pos, `"${k}" is translated twice into ${t.lang}`);
        keys.add(k);
        if (placeholders(k).join("|") !== placeholders(v).join("|")) err("TRANSLATION_PLACEHOLDERS", e.pos, `"${k}" into ${t.lang}: the translation must keep each {…} the text has, and add none (${placeholders(k).map((x) => `{${x}}`).join(" ") || "none"})`);
      }
      seen.set(t.lang, keys);
      const unused = t.entries.filter((e: any) => !used.has(exprKey(e.key)));
      if (unused.length) warn("TRANSLATION_UNUSED", unused[0].pos, `${unused.length} of the ${t.lang} translations are of text no page shows: ${unused.slice(0, 5).map((e: any) => JSON.stringify(exprKey(e.key))).join(", ")}`);
    }
    where = "app";
    const app: any = spec.decls.find((x) => x.kind === "app");
    const keys = [...new Set(pieces.map((p) => p.key))];
    for (const l of langs.slice(1)) {
      const missing = keys.filter((k) => !seen.get(l)?.has(k));
      if (missing.length) warn("TRANSLATION_MISSING", app?.pos ?? { line: 1, col: 1 }, `${missing.length} of the ${keys.length} texts the pages show have no ${l} translation, so ${l} pages show them as written: ${missing.slice(0, 5).map((k) => JSON.stringify(k)).join(", ")} (node lang/cli.ts translations <spec> ${l} prints them all)`);
    }
  }

  // Reachability: every non-internal action is offered by a screen, the API or a channel.
  for (const a of actions.values()) {
    if ((a as any).generated) continue; // the account flows' own: offered by their own screens
    where = `action ${a.name}`;
    if (a.noPeople && referencedActions.has(a.name)) err("PEOPLE_NO_OFFERED", a.pos, `${a.name} says callers api: only agents call it, but a screen, API route or channel offers it`);
    if (!a.internal && !a.noPeople && !referencedActions.has(a.name)) warn("ACTION_UNREACHABLE", a.pos, `no screen, API route or channel offers ${a.name}; the runtime generates /_auto/actions/${a.name} for it (cli scaffold prints it)`);
    if (a.internal && referencedActions.has(a.name) && ![...channels.values()].some((c) => [c.open, c.close, c.every?.target].some((t: any) => t?.name === a.name))) {
      warn("INTERNAL_ACTION_OFFERED", a.pos, `internal action ${a.name} is offered outside a channel`);
    }
  }

  // native components are the standard library's (lang/std/ui.crud), implemented by the compiler
  for (const d of spec.decls) if (d.kind === "native") { where = d.name; err("NATIVE_IN_APP", d.pos, `native ${d.name}: only the standard library declares native components; write a component instead`); }

  // Who may call: callers people | api | internal
  const agentsOn = [...identities.values()].some((d) => d.source === "token");
  for (const d of [...actions.values(), ...views.values()]) {
    where = `${label(d)}`;
    // a change whose row's entity the spec doesn't say: a write policy can't be applied to it
    for (const pos of (d as any).writeUnresolved ?? []) err("WRITE_POLICY_UNRESOLVED", pos, `${d.name} changes a row whose entity the check can't tell, so the policies for writes to an entity may not apply to it: give the row a typed parameter, loop over it, or read it with the(E where …)`);
    // a sign-in written as a loop over the rows matching the email: a wrong email matches none, so nothing runs and the action ends ok
    if (d.kind === "action") {
      const calls = (x: any): boolean => !!x && typeof x === "object" && (Array.isArray(x) ? x.some(calls) : (x.kind === "call" && x.name === "authenticates") || Object.entries(x).some(([k, v]) => k !== "pos" && calls(v)));
      const loops = (x: any): void => { if (!x || typeof x !== "object") return; if (Array.isArray(x)) { x.forEach(loops); return; } if (x.kind === "foreach" && calls(x.body)) err("AUTH_IN_LOOP", x.pos, `${d.name} checks a password inside a for each: if no row matches (an unknown email), the loop body never runs and the action ends ok. Look the row up with the_or_none(…) and write require user != none and authenticates(user.password, password) else unauthenticated`); for (const [k, v] of Object.entries(x)) if (k !== "pos") loops(v); };
      loops((d as any).body);
    }
    if (d.noPeople && !agentsOn) err("PEOPLE_NO_WITHOUT_AGENTS", d.pos, `${d.name} says callers api, but the app has no agent identity (identity … from token), so no one could call it`);
  }
  // Agents: an app with token access says what each callable is for, and lets people find /_agents.
  if (agentsOn) {
    const withheld = describe(spec).withheld;
    for (const w of withheld) if (!w.stated) {
      const d = actions.get(w.name)!; where = `action ${w.name}`;
      warn("AGENTS_NO_UNSTATED", d.pos, `${w.name} ${w.why}, so agents can't call it; say callers people at the top of its body, so the spec shows it`);
    }
    if (opts.source !== undefined) {
      const lines = opts.source.split("\n");
      const documented = (d: Decl) => /^\s*\/\//.test(lines[d.pos.line - 2] ?? "");
      const hidden = new Set(withheld.map((w) => w.name));
      const bare = [...actions.values(), ...views.values()].filter((d) => !d.internal && !(d as any).generated && !hidden.has(d.name) && !documented(d));
      where = "agents";
      if (bare.length) warn("AGENT_UNDOCUMENTED", bare[0].pos, `${bare.length} of the actions and views agents can call have no comment above them saying what they're for, which agents read as the description: ${bare.slice(0, 8).map((d) => d.name).join(", ")}${bare.length > 8 ? ", …" : ""}`);
    }
    const ui = JSON.stringify([...screens.values(), ...layouts.values(), ...components.values()]);
    where = "agents";
    if (!ui.includes('"/_agents"')) warn("AGENT_PAGE_UNLINKED", identities.get([...identities.values()].find((d) => d.source === "token")!.name)!.pos.line, `no screen links to /_agents, where people issue agent tokens; link it from an account or profile screen with <Link href="/_agents" label="…" />`);
  }
  // the_or_none(E where …) is none when no row matches and when two or more do (rt.TheOrNone):
  // unless the condition pins a unique key, "none" can mean "several", and an action that takes
  // it as "there is none" acts on a store it didn't expect. A key is pinned when the condition is
  // .f == value (or value == .f), joined with and, for every field of a unique key, or it/.id;
  // a singleton has one row; a data shape's listed rows must differ on the fields pinned
  {
    const pinned = (w: any, out: Set<string>): void => {
      if (!w) return;
      if (w.kind === "binary" && w.op === "and") { pinned(w.left, out); pinned(w.right, out); return; }
      if (w.kind === "binary" && w.op === "==") for (const [a, b] of [[w.left, w.right], [w.right, w.left]]) {
        const readsRow = (x: any): boolean => !!x && typeof x === "object" && (x.kind === "rowfield" || x.kind === "it" || Object.entries(x).some(([k, v]) => k !== "pos" && (Array.isArray(v) ? v.some(readsRow) : readsRow(v))));
        if (readsRow(b)) continue;   // .f == .g pins nothing
        if (a.kind === "rowfield") out.add(a.name);
        if (a.kind === "it") out.add("id");
      }
    };
    const litKey = (row: any[], fs: string[]) => JSON.stringify(fs.map((f) => { const v = row.find((x: any) => x.name === f)?.value; return v?.kind === "lit" ? v.value : v === undefined ? null : JSON.stringify(v, (k, x) => (k === "pos" ? undefined : x)); }));
    const unique = (d: any, fs: Set<string>): boolean => {
      if (d.singleton || fs.has("id")) return true;
      if ((d.uniques ?? []).some((u: string[]) => u.length && u.every((f) => fs.has(f)))) return true;
      if (Array.isArray(d.rows) && fs.size) { const ks = d.rows.map((r: any[]) => litKey(r, [...fs])); return new Set(ks).size === ks.length; }
      return false;
    };
    const walk = (x: any): void => {
      if (!x || typeof x !== "object") return;
      if (Array.isArray(x)) { x.forEach(walk); return; }
      if (x.kind === "query" && x.op === "the_or_none") {
        const d = entities.get(x.entity);
        const fs = new Set<string>(); pinned(x.where, fs);
        if (d && !unique(d, fs)) {
          const keys = (d.uniques ?? []).map((u: string[]) => `(${u.join(", ")})`);
          warn("LOOKUP_NOT_UNIQUE", x.pos, `the_or_none(${x.entity} where …) can match more than one ${x.entity}, and is none when it does, as when none matches: match ${keys.length ? `a unique key ${keys.join(" or ")}` : `a unique key (${x.entity} declares none: add one with unique (…))`} with ==, or say which row you mean with first_or_none, or ask exists(…)`);
        }
      }
      for (const [k, v] of Object.entries(x)) if (k !== "pos") walk(v);
    };
    for (const d of spec.decls) { where = label(d); walk(d); }
  }

  // class names no stylesheet of the app defines: a typo (class="seleted"), or a rule missing.
  // Only when every stylesheet the theme lists is beside the spec (assets/), and read there
  if (opts.dir) {
    const theme: any = spec.decls.find((d: any) => d.kind === "theme");
    const sheets: string[] = (theme?.props?.stylesheets?.items ?? []).map((x: any) => x.value).filter((x: any) => typeof x === "string");
    const files = sheets.map((s) => join(opts.dir!, "assets", s));
    if (sheets.length && files.every((f) => existsSync(f))) {
      const known = new Set<string>();
      for (const f of files) for (const c of cssClasses(readFileSync(f, "utf8"))) known.add(c);
      const seen = new Set<string>();
      const walk = (x: any, where: string) => {
        if (!x || typeof x !== "object") return;
        if (Array.isArray(x)) { x.forEach((y) => walk(y, where)); return; }
        if (x.kind === "el" && x.attrs?.class && x.attrs.class !== true) for (const c of classNames(x.attrs.class)) {
          if (known.has(c.name) || seen.has(`${where}|${c.name}`)) continue;
          seen.add(`${where}|${c.name}`);
          const at = c.pos?.line ? c.pos : x.pos;
          warn("UI_CLASS_UNKNOWN", at, `class ${c.name} isn't in the app's stylesheets (${sheets.join(", ")})${didYouMean(c.name, known)}`);
        }
        for (const [k, v] of Object.entries(x)) if (k !== "pos") walk(v, where);
      };
      for (const d of spec.decls as any[]) if (["screen", "component", "layout"].includes(d.kind)) { where = label(d); walk(d, label(d)); }
      const cls: any = theme?.props?.classes;
      for (const [k, v] of Object.entries(cls?.fields ?? {})) for (const c of classNames(v)) if (!known.has(c.name))
        { where = `theme ${theme.name}`; warn("UI_CLASS_UNKNOWN", theme.pos, `the theme's ${k} class ${c.name} isn't in its stylesheets${didYouMean(c.name, known)}`); }
    }
  }

  // a function that reads the database is a query (query member(…) = exists(…)); a fn is pure
  // (docs/design/explicit-loading.md). What reads it: a query of a stored entity (count, exists,
  // all, list, the, sum…), a singleton's field, a view, or a call of a function that does.
  {
    const fns = spec.decls.filter((d: any) => d.kind === "fn" || d.kind === "predicate") as any[];
    const stored = new Set(spec.decls.filter((d: any) => d.kind === "entity" || d.kind === "singleton").map((d: any) => d.name));
    const singletons = new Set(spec.decls.filter((d: any) => d.kind === "singleton").map((d: any) => d.name));
    for (const s of spec.decls.filter((d: any) => d.kind === "subset") as any[]) stored.add(s.name);
    const views = new Set(spec.decls.filter((d: any) => d.kind === "view").map((d: any) => d.name));
    // the first read in a body, said as the spec writes it (or a called query's name)
    const firstRead = (x: any, reads: Set<string>): string | null => {
      if (!x || typeof x !== "object") return null;
      if (Array.isArray(x)) { for (const y of x) { const r = firstRead(y, reads); if (r) return r; } return null; }
      if (["query", "listq", "all"].includes(x.kind) && stored.has(x.entity)) return `${x.kind === "query" ? x.op : x.kind === "all" ? "all" : "list"}(… ${x.entity} …)`;
      if (x.kind === "name" && singletons.has(x.name)) return x.name;
      if (x.kind === "call" && (views.has(x.name) || reads.has(x.name))) return `${x.name}(…)`;
      for (const [k, v] of Object.entries(x)) if (k !== "pos") { const r = firstRead(v, reads); if (r) return r; }
      return null;
    };
    // a call reads when the function it calls does: worked out until nothing changes
    const reads = new Set<string>();
    for (let changed = true; changed; ) { changed = false; for (const d of fns) if (!reads.has(d.name) && firstRead(d.body, reads)) { reads.add(d.name); changed = true; } }
    for (const d of fns) {
      where = label(d);
      const r = firstRead(d.body, reads);
      if (r && !d.queries) err("FN_QUERIES", d.pos, `${d.name} reads the database (${r}): declare it query ${d.name}(…), as a fn is pure (did you mean query?)`);
      else if (!r && d.queries && !d.test) warn("QUERY_PURE", d.pos, `query ${d.name} reads nothing from the database: declare it fn ${d.name}(…) (did you mean fn?)`);
    }
  }

  // a fn's let nothing reads (the parser put each let's value where its name was used)
  for (const d of spec.decls as any[]) for (const l of d.unusedLets ?? []) { where = label(d); warn("LET_UNUSED", l.pos, `let ${l.name} in ${d.name} is read nowhere: remove it, or use it where it was meant`); }

  // declarations nothing names: dead, or a use missing. Counted in the source without its
  // comments and strings; words in markup text count, so they can hide one, never report a used one
  if (opts.source !== undefined) {
    const code = withoutText(opts.source).replace(/(^|[ \t])\/\/[^\n]*/g, "$1");
    const uses = new Map<string, number>();
    for (const m of code.matchAll(/[A-Za-z_]\w*/g)) uses.set(m[0], (uses.get(m[0]) ?? 0) + 1);
    const UNUSED_KINDS: Record<string, string> = { fn: "function", predicate: "predicate", component: "component", layout: "layout", enum: "enum", data: "data shape", extern: "extern" };
    // (one of an overloaded name is used when a call picked it)
    const called = new Set<string>();
    const calls = (x: any): void => { if (x && typeof x === "object") { if (x.kind === "call") called.add(x.name); for (const v of Object.values(x)) calls(v); } };
    if (spec.overloads) calls(spec.decls);
    const unused = (d: any) => (d.overloadOf ? !called.has(d.name) : (uses.get(d.name) ?? 0) <= 1);
    for (const d of spec.decls) if (UNUSED_KINDS[d.kind] && d.pos.line > 0 && !(d as any).std && !(d as any).test && unused(d)) {
      where = `${label(d)}`;
      warn("DECL_UNUSED", d.pos, `${UNUSED_KINDS[d.kind]} ${(d as any).overloadOf ?? d.name}${(d as any).overloadOf ? ` (for ${d.params[0].type.name})` : ""} is used nowhere: remove it, or use it where it was meant`);
    }
  }
  // ---- lookups: <Markdown include={page_text(w, _)} files={image_url(w, _)} known={page_exists(w, _)}>.
  // The element calls the function with each name the text uses, in place of _: one _, its last
  // argument, giving text (known: a Bool). known may be a list of every name instead.
  {
    const allowed = new Set<any>();
    const walk = (x: any, fn: (n: any) => void): void => { if (!x || typeof x !== "object") return; if (Array.isArray(x)) { for (const y of x) walk(y, fn); return; } fn(x); for (const [k, v] of Object.entries(x)) if (k !== "pos") walk(v, fn); };
    for (const d of spec.decls) {
      where = label(d);
      walk(d, (n) => {
        if (n.kind !== "el" || (n.name !== "markdown" && n.name !== "markdown_editor")) return;
        // an editor's known, images and files are lookups too, signed into the page for it to ask
        // (rt/lookup.go): no list of names or images goes in the page
        const tag = n.name === "markdown" ? "Markdown" : "MarkdownEditor";
        for (const k of n.name === "markdown" ? ["include", "files", "known"] : ["known", "images", "files"]) {
          const e = n.attrs?.[k];
          if (!e) continue;
          if (e === true) {
            if (tag === "MarkdownEditor" && k === "files") err("LOOKUP", n.pos, `<MarkdownEditor files> is the lookup its preview asks for a [[File:Name]]'s address, as <Markdown files> is: files={image_url(p.wiki, _)}`);
            continue;
          }
          // a list of every name: each render reads every name, and any change to one drops the page
          if (k === "known" && !(e.kind === "call" && e.args?.some((a: any) => a?.kind === "hole"))) {
            err("MARKDOWN_KNOWN_LIST", e.pos ?? n.pos, `<${tag} known={…}> given a list reads every name each time ${tag === "Markdown" ? "the text is shown" : "the editor's page is made, and sends them all to the browser"}, so a page costs more as the names grow, and any change to one drops it from the cache. Give it a lookup instead, a query of the spec with _ for the name: known={page_exists(p.wiki, _)}, with query page_exists(w: Wiki, title: Text): Bool = exists(Page where .wiki == w and .key == lower(title))`);
            continue;
          }
          const holes = e.kind === "call" ? e.args.filter((a: any) => a?.kind === "hole") : [];
          const target = e.kind === "call" ? (spec.decls.find((x: any) => (x.kind === "fn" || x.kind === "query" || x.kind === "predicate") && x.name === e.name) as any) : undefined;
          if (e.kind !== "call" || holes.length !== 1 || e.args[e.args.length - 1]?.kind !== "hole" || !target)
            err("LOOKUP", e.pos ?? n.pos, `<${tag} ${k}={…}> is a call of a function or query of the spec with _ as its last argument, where each ${k === "images" ? "text typed in the picker" : "name"} goes: ${k}={${k === "files" ? "image_url" : k === "known" ? "page_exists" : k === "images" ? "image_search" : "page_text"}(p.wiki, _)}${k === "images" ? ", giving \"address|caption\" lines for what's typed (a few dozen at most)" : ""}`);
          else allowed.add(holes[0]);
        }
      });
    }
    for (const d of spec.decls) { where = label(d); walk(d, (n) => { if (n.kind === "hole" && !allowed.has(n)) err("UNKNOWN_NAME", n.pos, "_ is the name a lookup is given, only as the last argument of <Markdown include={…}>, files={…} or known={…}"); }); }
  }
  return out;
}

function snake(s: string): string { return s.replace(/([a-z])([A-Z])/g, "$1_$2").toLowerCase(); }
