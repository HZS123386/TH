/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.tsx'],
  // Preserve the original form controls, heading metrics and native dialogs.
  corePlugins: { preflight: false },
}
