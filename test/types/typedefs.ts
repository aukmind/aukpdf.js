import type { AnnotationLayerParameters } from "pdfjs-dist/types/src/display/annotation_layer";
import type { PDFViewerOptions } from "pdfjs-dist/types/web/pdf_viewer";

// A JSDoc `@typedef {import(...)}` whose path doesn't resolve is emitted as
// `any`, without any error, so check that these parameter types are resolved.
type IsAny<T> = 0 extends 1 & T ? true : false;

const typedefsResolve: [
  IsAny<AnnotationLayerParameters["annotationEditorUIManager"]>,
  IsAny<AnnotationLayerParameters["optionalContentConfig"]>,
] = [false, false];

// All the options that the `PDFViewer` constructor reads must be declared.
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
