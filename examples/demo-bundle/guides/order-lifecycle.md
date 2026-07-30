---
type: Playbook
title: Order lifecycle
description: Explains how an order moves from creation to settlement.
tags: [operations, orders]
status: stable
generated: { by: human:example-author, at: 2026-07-28T00:00:00Z }
---

# States

1. The [Orders API](/api/orders.md) accepts the order.
2. Payment moves the order to `settled`.
3. Settled orders contribute to the [revenue metric](/metrics/revenue.md).

An order remains unsettled while payment processing is incomplete. Operational workflows should investigate orders that remain in that state beyond the expected processing window and confirm settlement before including their value in financial reporting.
