/** Reads a WSDL and everything it imports, following relative and absolute locations. */
import { attr, children, parseXml, WSDL, WSDL2, XS } from "./xml";

export type ReadText = (location: string) => Promise<string>;

/** `ns` is the effective target namespace: an included schema without one takes that of the schema including it. */
export type Schema = { root: Element; ns: string };
export type LoadedWsdl = { definitions: Element[]; schemas: Schema[]; warnings: string[] };

const MAX_DOCUMENTS = 500;
const isUrl = (s: string) => /^https?:\/\//i.test(s);

/** Absolute location of `ref` as written in the document at `base`. Undefined when it may not be read. */
export const resolveLocation = (base: string, ref: string): string | undefined => {
  if (isUrl(base) || isUrl(ref)) {
    try {
      const url = new URL(ref, isUrl(base) ? base : undefined);
      // A document from the network must not be able to name files on this computer.
      return isUrl(url.href) ? url.href : undefined;
    } catch {
      return undefined;
    }
  }
  if (/^file:/i.test(ref)) ref = decodeURIComponent(ref.replace(/^file:\/\/(localhost)?/i, "").replace(/^\/([a-z]:)/i, "$1"));
  const path = ref.replace(/\\/g, "/");
  const absolute = path.startsWith("/") || /^[a-z]:\//i.test(path);
  const parts: string[] = [];
  for (const part of (absolute ? path : `${base.replace(/\\/g, "/").replace(/[^/]*$/, "")}${path}`).split("/")) {
    if (part === ".." && parts.length > 1) parts.pop();
    else if (part !== ".") parts.push(part);
  }
  return parts.join("/");
};

export const loadWsdl = async (location: string, read: ReadText, text?: string): Promise<LoadedWsdl> => {
  const out: LoadedWsdl = { definitions: [], schemas: [], warnings: [] };
  const seen = new Set<string>();
  const documents = new Map<string, Promise<Element>>();

  const open = (at: string) => {
    if (!documents.has(at)) {
      if (documents.size >= MAX_DOCUMENTS) throw new Error(`more than ${MAX_DOCUMENTS} linked files`);
      documents.set(at, read(at).then((t) => parseXml(t, at)));
    }
    return documents.get(at)!;
  };

  const follow = async (from: string, ref: string, use: (root: Element, at: string) => Promise<void>) => {
    const at = resolveLocation(from, ref);
    if (!at) return void out.warnings.push(`Skipped ${ref}: not a location that can be read`);
    let root: Element;
    try {
      root = await open(at);
    } catch (error: any) {
      return void out.warnings.push(`Could not read ${ref}: ${error?.message || error}`);
    }
    await use(root, at);
  };

  const addSchema = async (root: Element, at: string, ns: string, id: string): Promise<void> => {
    if (seen.has(`${id}|${ns}`)) return;
    seen.add(`${id}|${ns}`);
    out.schemas.push({ root, ns });
    for (const link of children(root, XS, "import", "include", "redefine")) {
      const ref = attr(link, "schemaLocation");
      if (!ref) continue; // the namespace is defined elsewhere in the WSDL, or is built in
      await follow(at, ref, async (linked, linkedAt) => {
        if (linked.localName !== "schema") return void out.warnings.push(`Skipped ${ref}: not an XML schema`);
        await addSchema(linked, linkedAt, attr(linked, "targetNamespace") ?? (link.localName === "import" ? "" : ns), linkedAt);
      });
    }
  };

  const addDefinitions = async (root: Element, at: string): Promise<void> => {
    if (seen.has(at)) return;
    seen.add(at);
    out.definitions.push(root);
    let inline = 0;
    for (const types of children(root, WSDL, "types")) {
      for (const schema of children(types, XS, "schema")) await addSchema(schema, at, attr(schema, "targetNamespace") ?? "", `${at}#${inline++}`);
    }
    for (const link of children(root, WSDL, "import")) {
      const ref = attr(link, "location");
      if (!ref) continue;
      await follow(at, ref, async (linked, linkedAt) => {
        if (linked.localName === "schema") await addSchema(linked, linkedAt, attr(linked, "targetNamespace") ?? "", linkedAt);
        else if (linked.localName === "definitions") await addDefinitions(linked, linkedAt);
        else out.warnings.push(`Skipped ${ref}: not a WSDL`);
      });
    }
  };

  const root = parseXml(text ?? (await read(location)), location.split(/[\\/]/).pop() || location);
  if (root.namespaceURI === WSDL2) throw new Error("This is a WSDL 2.0 file. Only WSDL 1.1 is supported (it covers SOAP 1.1 and 1.2).");
  if (root.localName !== "definitions" || root.namespaceURI !== WSDL) throw new Error("This is not a WSDL file: it has no <definitions> element.");
  await addDefinitions(root, location);
  return out;
};
