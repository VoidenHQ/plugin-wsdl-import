/** Small DOM helpers. The platform's own parser is used: it never loads external entities. */

export const XS = "http://www.w3.org/2001/XMLSchema";
export const WSDL = "http://schemas.xmlsoap.org/wsdl/";
export const WSDL2 = "http://www.w3.org/ns/wsdl";

export const parseXml = (text: string, where: string): Element => {
  const doc = new DOMParser().parseFromString(text.replace(/^\uFEFF/, "").trimStart(), "application/xml");
  const error = doc.getElementsByTagName("parsererror")[0];
  if (error || !doc.documentElement) {
    throw new Error(`${where} is not valid XML${error?.textContent ? `: ${error.textContent.trim().split("\n")[0].slice(0, 200)}` : ""}`);
  }
  return doc.documentElement;
};

/** Child elements, optionally by namespace and local name. */
export const children = (el: Element | undefined, ns?: string, ...names: string[]): Element[] => {
  if (!el) return [];
  return Array.from(el.children).filter((c) => (!ns || c.namespaceURI === ns) && (!names.length || names.includes(c.localName)));
};

export const child = (el: Element | undefined, ns: string, ...names: string[]): Element | undefined => children(el, ns, ...names)[0];

export const attr = (el: Element, name: string): string | undefined => el.getAttribute(name) ?? undefined;

export type QName = { ns: string; name: string };

/** Resolve "prefix:name" where it is written. Without a prefix it is the default namespace, or none. */
export const resolveQName = (el: Element, value: string): QName => {
  const [prefix, name] = value.trim().includes(":") ? value.trim().split(":", 2) : ["", value.trim()];
  return { ns: el.lookupNamespaceURI(prefix || null) ?? "", name };
};

export const key = ({ ns, name }: QName) => `{${ns}}${name}`;

export const escapeText = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
export const escapeAttr = (s: string) => escapeText(s).replace(/"/g, "&quot;");
export const comment = (s: string) => `<!-- ${s.replace(/--+/g, "-")} -->`;
