/** Tiny HTML templating for markup built outside Handlebars. Works without a DOM, so it can be tested in Node. */

const ENTITIES = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };

class SafeHTML extends String {}

/** Marks a string as trusted markup, so that `html` does not escape it. */
export const raw = (markup) => new SafeHTML(markup ?? "");

function render(value) {
  if (value === null || value === undefined || value === false) return "";
  if (Array.isArray(value)) return value.map(render).join("");
  if (value instanceof SafeHTML) return String(value);
  return String(value).replace(/[&<>"']/g, (char) => ENTITIES[char]);
}

/** Template tag: every value is escaped unless it comes from `html` or `raw`. Lists are joined, empty values dropped. */
export function html(strings, ...values) {
  return raw(strings.reduce((out, part, i) => out + render(values[i - 1]) + part));
}
