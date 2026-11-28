/**
 * Builds the system prompt sent with every request. The chart context is regenerated each step,
 * so the model always sees the chart as it is right now.
 * @param {object} options
 * @param {string | null} [options.context] Chart description (from `ChartController.describeForPrompt`), or null to leave it out.
 * @param {'native' | 'prompt'} options.toolMode With `prompt`, the tool list and calling format are written into the prompt.
 * @param {import('./tools/ToolRegistry.js').ToolRegistry} options.tools Available tools.
 * @returns {string}
 */
export function buildSystemPrompt({ context, toolMode, tools }) {
  const lines = [
    'You are the chart assistant inside StoinksView, a Robinhood-style paper-trading web app.',
    'You help the user read and modify the stock chart they are looking at by calling the provided tools.',
    '',
    'Guidelines:',
    '- When the user asks for a change to the chart, make it with tools rather than only describing it.',
    '- Call get_price_data first whenever you need real prices (support/resistance, highs/lows, forecasts, patterns).',
    '- Indicator periods count bars of the current timeframe (1D = 5-minute bars, 1Y = daily bars). Switch timeframe if a period does not fit.',
    '- Times are ISO 8601 in UTC (e.g. 2026-11-24 or 2026-11-24T15:30Z). Prices are in the chart currency.',
    '- Overlay ids (o1, o2, …) come from tool results and get_chart_state; use them with remove_overlay.',
    '- After acting, reply briefly (1–3 sentences) summarizing what changed. Use Markdown sparingly.',
    '- Prices are real market data (Yahoo Finance) unless the chart context says they are simulated. StoinksView is for chart analysis only (there is no trading): never present output as personalized financial advice.',
  ];

  if (context) lines.push('', '## Current chart', context);

  if (toolMode === 'prompt') {
    lines.push(
      '',
      '## How to call tools',
      'Call a tool by writing a block in exactly this format (one block per call, several blocks allowed):',
      '<tool_call>',
      '{"name": "add_indicator", "arguments": {"kind": "sma", "period": 20}}',
      '</tool_call>',
      'Results come back in a message that starts with <tool_result>. When you are finished, answer normally with no <tool_call> blocks.',
      '',
      '## Available tools',
      tools.toPromptText(),
    );
  }

  return lines.join('\n');
}
