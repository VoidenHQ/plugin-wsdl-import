/** Builds sample XML from XML Schema. */
import type { Schema } from "./loader";
import { attr, child, children, comment, escapeAttr, escapeText, key, resolveQName, XS, type QName } from "./xml";

const XSI = "http://www.w3.org/2001/XMLSchema-instance";
const SOAP_ENC = ["http://schemas.xmlsoap.org/soap/encoding/", "http://www.w3.org/2003/05/soap-encoding"];
/** Past this many elements optional ones are left out, so huge industry schemas stay usable. */
const MAX_ELEMENTS = 1500;
const MAX_DEPTH = 24;

const SAMPLES: Record<string, string> = {
  boolean: "false",
  date: "2025-01-01",
  dateTime: "2025-01-01T00:00:00Z",
  time: "00:00:00Z",
  duration: "P1D",
  gYear: "2025",
  gYearMonth: "2025-01",
  gMonth: "--01",
  gMonthDay: "--01-01",
  gDay: "---01",
  anyURI: "https://example.com",
  base64Binary: "AA==",
  hexBinary: "00",
  language: "en",
  positiveInteger: "1",
  negativeInteger: "-1",
};
for (const t of ["int", "integer", "long", "short", "byte", "decimal", "float", "double", "nonNegativeInteger", "nonPositiveInteger", "unsignedInt", "unsignedLong", "unsignedShort", "unsignedByte"]) SAMPLES[t] = "0";

const NUMBERS = /^(?:0|1|-1)$/;

type Component = { el: Element; schema: Schema };
type Kind = "element" | "type" | "group" | "attribute" | "attributeGroup";
type Content = { attributes: Map<string, string>; children: string[]; text?: string };

/** Hands out ns1, ns2… and declares them all on the envelope. */
export class Namespaces {
  private readonly prefixes = new Map<string, string>();
  constructor(fixed: Record<string, string> = {}) {
    for (const [prefix, ns] of Object.entries(fixed)) this.prefixes.set(ns, prefix);
  }
  prefix(ns: string): string {
    if (!this.prefixes.has(ns)) {
      const n = [...this.prefixes.values()].filter((p) => /^ns\d+$/.test(p)).length + 1;
      this.prefixes.set(ns, ns === XSI ? "xsi" : ns === XS ? "xsd" : `ns${n}`);
    }
    return this.prefixes.get(ns)!;
  }
  name({ ns, name }: QName): string {
    return ns ? `${this.prefix(ns)}:${name}` : name;
  }
  declarations(): string {
    return [...this.prefixes].map(([ns, prefix]) => ` xmlns:${prefix}="${escapeAttr(ns)}"`).join("");
  }
}

const indent = (lines: string[]) => lines.flatMap((l) => l.split("\n")).map((l) => `  ${l}`);

export class SchemaSet {
  private readonly components = new Map<string, Component>();
  private readonly derived = new Map<string, Component[]>();
  private readonly substitutes = new Map<string, Component[]>();
  readonly warnings = new Set<string>();

  constructor(schemas: Schema[]) {
    const add = (map: Map<string, Component[]>, id: string, c: Component) => map.set(id, [...(map.get(id) ?? []), c]);
    for (const schema of schemas) {
      // A redefine holds new versions of components from the file it names; they win.
      const own = children(schema.root, XS);
      const redefined = own.filter((e) => e.localName === "redefine").flatMap((e) => children(e, XS));
      for (const el of [...own, ...redefined]) {
        const name = attr(el, "name");
        const kind = /^(?:simple|complex)Type$/.test(el.localName) ? "type" : (el.localName as Kind);
        if (!name || !["element", "type", "group", "attribute", "attributeGroup"].includes(kind)) continue;
        const component = { el, schema };
        const id = `${kind}${key({ ns: schema.ns, name })}`;
        if (!this.components.has(id) || redefined.includes(el)) this.components.set(id, component);
        const base = kind === "type" && child(child(el, XS, "complexContent", "simpleContent"), XS, "extension", "restriction");
        if (base && attr(base, "base")) add(this.derived, key(this.resolve(component, attr(base, "base")!, base)), component);
        const head = kind === "element" && attr(el, "substitutionGroup");
        if (head) add(this.substitutes, key(this.resolve(component, head)), component);
      }
    }
  }

  /** In a schema that took over its includer's namespace, plain names refer to that namespace. */
  private resolve({ schema }: Component, value: string, at?: Element): QName {
    const q = resolveQName(at ?? schema.root, value);
    return q.ns || attr(schema.root, "targetNamespace") ? q : { ...q, ns: schema.ns };
  }

  private find(kind: Kind, name: QName): Component | undefined {
    const found = this.components.get(`${kind}${key(name)}`);
    if (!found && name.ns !== XS && !SOAP_ENC.includes(name.ns)) this.warnings.add(`${kind} ${name.name} is not defined in the WSDL or its schemas`);
    return found;
  }

  /** Sample for a global element, e.g. the body of a document-style message. */
  element(name: QName, ns: Namespaces): string {
    const found = this.find("element", name);
    if (!found) return `<${ns.name(name)}>${comment("definition not found")}</${ns.name(name)}>`;
    return new Sampler(this, ns).globalElement(found, name);
  }

  /** Sample for an element named by the WSDL itself with a schema type: an RPC parameter. */
  typed(name: string, type: QName, ns: Namespaces, encoded: boolean): string {
    return new Sampler(this, ns, encoded).typedElement(name, type);
  }

  /** @internal */
  readonly access = {
    find: (kind: Kind, name: QName) => this.find(kind, name),
    resolve: (c: Component, value: string, at?: Element) => this.resolve(c, value, at),
    derived: (name: QName) => this.derived.get(key(name)) ?? [],
    substitutes: (name: QName) => this.substitutes.get(key(name)) ?? [],
  };
}

class Sampler {
  private count = 0;
  /** Types and elements being written right now, to stop at recursion. */
  private readonly open: Element[] = [];

  constructor(private readonly set: SchemaSet, private readonly ns: Namespaces, private readonly encoded = false) {}

  globalElement(component: Component, name: QName): string {
    if (attr(component.el, "abstract") === "true") {
      const substitute = this.set.access.substitutes(name).find((c) => attr(c.el, "abstract") !== "true");
      if (!substitute) return comment(`${name.name} is abstract and nothing replaces it`);
      return this.globalElement(substitute, { ns: substitute.schema.ns, name: attr(substitute.el, "name")! });
    }
    return this.write(this.ns.name(name), component, this.elementType(component));
  }

  typedElement(name: string, type: QName): string {
    return this.write(name, undefined, type);
  }

  private elementType(c: Component): QName | Component | undefined {
    const type = attr(c.el, "type");
    if (type) return this.set.access.resolve(c, type, c.el);
    const inline = child(c.el, XS, "complexType", "simpleType");
    if (inline) return { el: inline, schema: c.schema };
    const head = attr(c.el, "substitutionGroup");
    const target = head && this.set.access.find("element", this.set.access.resolve(c, head, c.el));
    return target ? this.elementType(target) : undefined;
  }

  private write(tag: string, element: Component | undefined, type: QName | Component | undefined): string {
    this.count++;
    const fixed = element && (attr(element.el, "fixed") ?? attr(element.el, "default"));
    const content: Content = { attributes: new Map(), children: [] };
    if (this.encoded && type && "name" in type) content.attributes.set(this.ns.name({ ns: XSI, name: "type" }), this.ns.name(type));
    this.fill(content, type);
    const attributes = [...content.attributes].map(([k, v]) => ` ${k}="${escapeAttr(v)}"`).join("");
    if (content.children.length) return [`<${tag}${attributes}>`, ...indent(content.children), `</${tag}>`].join("\n");
    const text = fixed ?? content.text;
    return text ? `<${tag}${attributes}>${escapeText(text)}</${tag}>` : `<${tag}${attributes}/>`;
  }

  private fill(content: Content, type: QName | Component | undefined): void {
    if (!type) return;
    if ("name" in type) {
      if (type.ns === XS || SOAP_ENC.includes(type.ns)) {
        content.text = /^any(Type|SimpleType)$/.test(type.name) ? "" : SAMPLES[type.name] ?? "string";
        return;
      }
      const found = this.set.access.find("type", type);
      if (!found) return void content.children.push(comment(`type ${type.name} not found`));
      if (attr(found.el, "abstract") === "true") {
        const concrete = this.concrete(type);
        if (!concrete) return void content.children.push(comment(`type ${type.name} is abstract and has no concrete type`));
        const name = { ns: concrete.schema.ns, name: attr(concrete.el, "name")! };
        content.attributes.set(this.ns.name({ ns: XSI, name: "type" }), this.ns.name(name));
        return this.fill(content, concrete);
      }
      return this.fill(content, found);
    }
    if (this.open.includes(type.el) || this.open.length > MAX_DEPTH) return void content.children.push(comment("repeats"));
    this.open.push(type.el);
    if (type.el.localName === "simpleType") content.text = this.simple(type);
    else this.complex(content, type, type.el);
    this.open.pop();
  }

  private concrete(type: QName, seen = new Set<string>()): Component | undefined {
    if (seen.has(key(type))) return undefined;
    seen.add(key(type));
    for (const c of this.set.access.derived(type)) {
      if (attr(c.el, "abstract") !== "true") return c;
      const deeper = this.concrete({ ns: c.schema.ns, name: attr(c.el, "name")! }, seen);
      if (deeper) return deeper;
    }
    return undefined;
  }

  private simple(c: Component): string {
    const restriction = child(c.el, XS, "restriction");
    if (restriction) return this.restricted(c, restriction);
    const list = child(c.el, XS, "list");
    const union = child(c.el, XS, "union");
    const source = list ?? union;
    const inline = child(source, XS, "simpleType");
    if (inline) return this.simple({ el: inline, schema: c.schema });
    const ref = source && (attr(source, "itemType") ?? attr(source, "memberTypes")?.trim().split(/\s+/)[0]);
    return ref ? this.textOf(this.set.access.resolve(c, ref, source)) : "string";
  }

  private restricted(c: Component, restriction: Element): string {
    const facet = (name: string) => child(restriction, XS, name)?.getAttribute("value") ?? undefined;
    const first = facet("enumeration");
    if (first !== undefined) return first;
    const inline = child(restriction, XS, "simpleType");
    const base = attr(restriction, "base");
    let value = inline ? this.simple({ el: inline, schema: c.schema }) : base ? this.textOf(this.set.access.resolve(c, base, restriction)) : "string";
    const min = facet("minInclusive");
    const max = facet("maxInclusive");
    if (NUMBERS.test(value)) {
      if (min !== undefined && Number(min) > Number(value)) value = min;
      else if (max !== undefined && Number(max) < Number(value)) value = max;
    } else if (value === "string") {
      const length = Number(facet("length") ?? NaN);
      const shortest = Number(facet("minLength") ?? NaN);
      const longest = Number(facet("maxLength") ?? NaN);
      const size = Math.min(!Number.isNaN(length) ? length : Math.min(Math.max(value.length, shortest || 0), Number.isNaN(longest) ? Infinity : longest), 256);
      value = size <= value.length ? value.slice(0, size) : value.padEnd(size, "x");
    }
    return value;
  }

  private textOf(type: QName): string {
    const content: Content = { attributes: new Map(), children: [] };
    this.fill(content, type);
    return content.text ?? "string";
  }

  private complex(content: Content, c: Component, el: Element): void {
    const derivation = child(child(el, XS, "complexContent", "simpleContent"), XS, "extension", "restriction");
    if (derivation) {
      const base = attr(derivation, "base") ? this.set.access.resolve(c, attr(derivation, "base")!, derivation) : undefined;
      if (base && SOAP_ENC.includes(base.ns) && base.name === "Array") return this.encodedArray(content, c, derivation);
      if (base && derivation.parentElement!.localName === "simpleContent") {
        content.text = derivation.localName === "restriction" ? this.restricted(c, derivation) : this.textOf(base);
        const parent = base.ns !== XS && this.set.access.find("type", base);
        if (parent && parent.el.localName === "complexType") this.attributesOnly(content, parent);
      } else if (base && base.ns !== XS) {
        const parent = this.set.access.find("type", base);
        // A restriction lists its elements again, so only attributes come from the base.
        if (parent && derivation.localName === "extension" && !this.open.includes(parent.el)) this.complex(content, parent, parent.el);
        else if (parent) this.attributesOnly(content, parent);
      }
    }
    const holder = derivation ?? el;
    for (const group of children(holder, XS, "sequence", "all", "choice", "group")) this.particle(content.children, c, group, false);
    this.attributes(content, c, holder);
  }

  private attributesOnly(content: Content, c: Component) {
    const derivation = child(child(c.el, XS, "complexContent", "simpleContent"), XS, "extension", "restriction");
    const base = derivation && attr(derivation, "base") && this.set.access.resolve(c, attr(derivation, "base")!, derivation);
    const parent = base && base.ns !== XS && this.set.access.find("type", base);
    if (parent && parent.el !== c.el && parent.el.localName === "complexType") this.attributesOnly(content, parent);
    this.attributes(content, c, derivation ?? c.el);
  }

  private encodedArray(content: Content, c: Component, derivation: Element) {
    const spec = children(derivation, XS, "attribute").map((a) => a.getAttributeNS("http://schemas.xmlsoap.org/wsdl/", "arrayType")).find(Boolean);
    if (!spec) return;
    const type = this.set.access.resolve(c, spec.replace(/\[[\d,]*\]$/, ""), derivation);
    content.attributes.set(this.ns.name({ ns: SOAP_ENC[0], name: "arrayType" }), `${this.ns.name(type)}[1]`);
    content.children.push(this.write("item", undefined, type));
  }

  /** `optional` is inherited: everything in an optional group is optional. */
  private particle(out: string[], c: Component, el: Element, optional: boolean): void {
    if (el.namespaceURI !== XS || attr(el, "maxOccurs") === "0") return;
    const skippable = attr(el, "minOccurs") === "0";
    if ((skippable || optional) && this.count > MAX_ELEMENTS) return;

    switch (el.localName) {
      case "sequence":
      case "all":
        for (const item of children(el, XS)) this.particle(out, c, item, optional || skippable);
        return;
      case "choice": {
        const options = children(el, XS).filter((e) => e.localName !== "annotation");
        if (!options.length) return;
        const names = options.map((e) => attr(e, "name") ?? attr(e, "ref")?.split(":").pop() ?? e.localName);
        if (options.length > 1) out.push(comment(`Choose one of: ${names.join(", ")}`));
        // Prefer an option that does not lead back into something being written.
        this.particle(out, c, options.find((o) => !this.isRecursive(c, o)) ?? options[0], optional || skippable);
        return;
      }
      case "group": {
        const ref = attr(el, "ref");
        const group = ref && this.set.access.find("group", this.set.access.resolve(c, ref, el));
        if (!group || this.open.includes(group.el)) return;
        this.open.push(group.el);
        for (const item of children(group.el, XS)) this.particle(out, group, item, optional || skippable);
        this.open.pop();
        return;
      }
      case "any":
        out.push(comment("Any element may go here"));
        return;
      case "element":
        this.child(out, c, el, skippable, optional);
    }
  }

  private isRecursive(c: Component, el: Element): boolean {
    if (el.localName !== "element") return false;
    const ref = attr(el, "ref");
    const target = ref ? this.set.access.find("element", this.set.access.resolve(c, ref, el)) : { el, schema: c.schema };
    const type = target && this.elementType(target);
    const found = type && ("name" in type ? type.ns !== XS && this.set.access.find("type", type) : type);
    return !!found && this.open.includes(found.el);
  }

  private child(out: string[], c: Component, el: Element, skippable: boolean, optional: boolean) {
    const many = attr(el, "maxOccurs") === "unbounded" || Number(attr(el, "maxOccurs") ?? 1) > 1;
    if (this.isRecursive(c, el) && (skippable || optional)) return;
    const notes = [skippable && "Optional", many && "Can be repeated"].filter(Boolean);
    if (notes.length) out.push(comment(notes.join(". ")));

    const ref = attr(el, "ref");
    if (ref) {
      const name = this.set.access.resolve(c, ref, el);
      const target = this.set.access.find("element", name);
      out.push(target ? this.globalElement(target, name) : comment(`element ${name.name} not found`));
      return;
    }
    const form = attr(el, "form") ?? attr(c.schema.root, "elementFormDefault");
    const name = { ns: form === "qualified" ? c.schema.ns : "", name: attr(el, "name") ?? "element" };
    const self = { el, schema: c.schema };
    out.push(this.write(this.ns.name(name), self, this.elementType(self)));
  }

  private attributes(content: Content, c: Component, holder: Element): void {
    for (const el of children(holder, XS, "attribute", "attributeGroup")) {
      const ref = attr(el, "ref");
      if (el.localName === "attributeGroup") {
        const group = ref && this.set.access.find("attributeGroup", this.set.access.resolve(c, ref, el));
        if (group && !this.open.includes(group.el)) {
          this.open.push(group.el);
          this.attributes(content, group, group.el);
          this.open.pop();
        }
        continue;
      }
      const name = ref ? this.set.access.resolve(c, ref, el) : { ns: (attr(el, "form") ?? attr(c.schema.root, "attributeFormDefault")) === "qualified" ? c.schema.ns : "", name: attr(el, "name") ?? "" };
      const isXml = name.ns === "http://www.w3.org/XML/1998/namespace";
      const tag = isXml ? `xml:${name.name}` : this.ns.name(name);
      if (attr(el, "use") === "prohibited") content.attributes.delete(tag);
      // Attributes can't carry an "optional" comment, so only required ones are written.
      if (attr(el, "use") !== "required") continue;
      const target = ref && !isXml ? this.set.access.find("attribute", name) : { el, schema: c.schema };
      const value = attr(el, "fixed") ?? attr(el, "default") ?? (target ? this.attributeValue(target) : "string");
      content.attributes.set(tag, value);
    }
  }

  private attributeValue(c: Component): string {
    const fixed = attr(c.el, "fixed") ?? attr(c.el, "default");
    if (fixed !== undefined) return fixed;
    const inline = child(c.el, XS, "simpleType");
    if (inline) return this.simple({ el: inline, schema: c.schema });
    const type = attr(c.el, "type");
    return type ? this.textOf(this.set.access.resolve(c, type, c.el)) : "string";
  }
}
