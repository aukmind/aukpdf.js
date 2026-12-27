async function Decoder() {
  var _scriptName = import.meta.url;
  var scriptDirectory = "";
  try {
    scriptDirectory = new URL(".", _scriptName).href;
  } catch {}
}
Decoder();
var url = import.meta.url;
