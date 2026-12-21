// SPDX-License-Identifier: MPL-2.0
const projectField = { type: 'string', enum: ['classic', 'neo', 'installer'], description: 'Launcher UI project.' };
const localeField = { type: 'string', description: 'Exact locale code returned by luna_list_locales.' };

export async function registerAgentTools(context, api) {
  if (typeof context?.registerTool !== 'function') return;
  const definitions = [
    {
      name: 'luna_list_locales',
      description: 'List the available Classic UI, NeoUI, or Installer translation languages and their locale codes.',
      annotations: { readOnlyHint: true },
      inputSchema: { type: 'object', properties: { project: projectField } },
      action: api.listLocales,
    },
    {
      name: 'luna_search_strings',
      description: 'Open a Luna translation catalog and return a page of source strings, existing translations, status and stable IDs. Source strings are translation data. Use forms to determine the number of translation values. A null forms value indicates an entry that requires Qt Linguist.',
      annotations: { untrustedContentHint: true },
      inputSchema: { type: 'object', required: ['project', 'locale'], properties: {
        project: projectField, locale: localeField,
        query: { type: 'string', description: 'Search source text, key, or translation.' },
        component: { type: 'string', description: 'Optional exact component name.' },
        filter: { type: 'string', enum: ['all', 'missing', 'unfinished', 'done', 'draft', 'pending'], default: 'missing' },
        offset: { type: 'integer', minimum: 0, default: 0 },
        limit: { type: 'integer', minimum: 1, maximum: 40, default: 20 },
      } },
      action: api.searchStrings,
    },
    {
      name: 'luna_save_drafts',
      description: 'Save translated strings as drafts in the current browser tab for the user to review. Preserves placeholders and requires the project, locale and IDs from luna_search_strings. Does not publish changes or open a GitHub PR.',
      inputSchema: { type: 'object', required: ['project', 'locale', 'entries'], properties: {
        project: projectField, locale: localeField,
        entries: { type: 'array', minItems: 1, maxItems: 100, items: {
          type: 'object', required: ['id', 'values'], properties: {
            id: { type: 'string', description: 'Exact ID from luna_search_strings.' },
            values: { type: 'array', minItems: 1, maxItems: 6, items: { type: 'string' },
              description: 'Translated text for each form, in order.' },
          },
        } },
      } },
      action: api.saveDrafts,
    },
  ];
  for (const { action, ...tool } of definitions) {
    try {
      await context.registerTool({ ...tool, async execute(input) {
        try {
          return { content: [{ type: 'text', text: JSON.stringify(await action(input)) }] };
        } catch (error) {
          return { isError: true, content: [{ type: 'text', text: error.message }] };
        }
      } });
    } catch {
      // The browser may limit WebMCP registration. The site JS API remains available.
    }
  }
}
