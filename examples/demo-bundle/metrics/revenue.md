---
type: Metric
title: Recognized revenue
description: Gross settled order value before refunds.
tags: [finance, revenue]
status: stable
generated: { by: human:example-author, at: 2026-07-28T00:00:00Z }
---

# Definition

Sum the settled order totals produced through the [Orders API](/api/orders.md), excluding refunded value.

The metric is evaluated over the reporting period using the settlement timestamp rather than the order-creation timestamp. Partial and full refunds reduce recognized value in the period where the refund becomes effective, preventing refunded customer payments from remaining in the reported total.
