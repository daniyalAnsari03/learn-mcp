# Widgets in a monthly sales review

Some Stockroom tools show an interactive widget (an MCP App) when the AI app
supports it. The tool's text answer is always there too, so a review works in
apps without widgets.

| Tool | Widget | Use it in a review for |
| --- | --- | --- |
| `show_sales_dashboard` | Ordered KPI, trend or ranking, and orders panels | Month overview with totals and drill-down in one answer |
| `get_sales_summary` (`group_by: "month"`) | Sales chart (bars) | The trend: this month against the months before |
| `get_sales_summary` (`group_by: "product"` or `"customer"`) | Sales chart (bars) | The ranking of top products or customers |
| `list_orders` | Orders table, with a Next page button | Individual orders, only when asked or to check an odd number |
| `show_order_form` | Order form | Never in a review: it is for recording a new order |

Keep it light:

- Call each widget tool once per question. The user can page the orders
  table with its own Next page button, so you do not need to fetch more pages.
- Do not repeat every row of a chart or table in your text. Quote the two or
  three numbers the review needs.
- Use small limits (`limit: 3` to `5`) so the chart stays readable.
