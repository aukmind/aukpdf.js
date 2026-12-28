import type { AnnotationLayerParameters } from "pdfjs-dist/types/src/display/annotation_layer";
import type { PDFViewerOptions } from "pdfjs-dist/types/web/pdf_viewer";

// A JSDoc `@typedef {import(...)}` whose path doesn't resolve is emitted as
// `any`, without any error, so check that these parameter types are resolved.
type IsAny<T> = 0 extends 1 & T ? true : false;

const typedefsResolve: [
  IsAny<AnnotationLayerParameters["annotationEditorUIManager"]>,
  IsAny<AnnotationLayerParameters["optionalContentConfig"]>,
] = [false, false];

// These options of the `PDFViewer` constructor were missing from its typedef.
type UndeclaredViewerOptions = Exclude<
  | "abortSignal"
  | "altTextManager"
  | "commentManager"
  | "editorUndoBar"
  | "enableHighlightFloatingButton"
  | "enableNewAltTextWhenAddingImage"
  | "enableUpdatedAddImage"
  | "mlManager"
  | "signatureManager"
  | "viewerAlert",
  keyof PDFViewerOptions
>;
const viewerOptionsDeclared: [UndeclaredViewerOptions] extends [never]
  ? true
  : false = true;

console.log(typedefsResolve, viewerOptionsDeclared);
