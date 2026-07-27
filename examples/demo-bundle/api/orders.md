---
type: API Endpoint
title: Orders API
description: Creates and retrieves customer orders.
tags: [api, commerce]
status: stable
generated: { by: human:example-author, at: 2026-07-28T00:00:00Z }
---

# Endpoints

`POST /orders` creates an order. The resulting state transitions are described in the [order lifecycle](/guides/order-lifecycle.md).

Clients provide a customer identifier and order total. A successful response returns the new order identifier and its initial state. Consumers should treat the identifier as opaque and use it for later retrieval and operational correlation.

# Examples

```json
{ "customer_id": "cus_123", "total_usd": 84.50 }
```
