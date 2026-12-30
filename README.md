> A plugin for [Voiden](https://github.com/VoidenHQ/voiden).

# WSDL Importer

Turns a WSDL into ready-to-send SOAP requests, one `.void` file per operation. The endpoint, `SOAPAction`, content type and a sample XML body are filled in.

## Usage

- **From a URL:** open the command palette and run **Import WSDL (SOAP)**, then enter the address.
- **From a file:** right-click a `.wsdl` file and choose **Import WSDL...**, or open it and click **Import WSDL**.

Tick the operations you want and click **Create requests**. They go into a new folder named after the service, so existing files are never replaced.

If a service offers the same operations over SOAP 1.1 and 1.2, only the first is ticked.

## What is supported

- WSDL 1.1 with SOAP 1.1 and SOAP 1.2, document and RPC style
- WSDL and XSD files imported by the WSDL, by relative path or URL
- SOAP headers, inheritance, abstract types, groups, choices, enumerations, defaults and required attributes

Optional elements are included and marked with a comment. Optional attributes are left out.

## Limits

- WSDL 2.0 is not supported.
- A URL that asks for a login can't be read. Download the WSDL and import the file.
- Values that must match a text pattern get a plain placeholder to replace.
- WS-Security headers are only added when the WSDL describes them as SOAP headers.

## Development

```bash
npm install
npm test
npm run build
```
