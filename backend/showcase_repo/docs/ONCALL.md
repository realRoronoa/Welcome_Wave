# On-Call Rota & Escalation

- **Rota ownership:** Priya (`@priya-mgr`) sets the on-call rota each month. Swaps are agreed in the team channel (`#mini-policy-engine`) and noted in the rota.
- **Primary responders:**
  - Policy Engine (`engine/`, `policies/`): Ravi (`@ravi-dev`), Tom (`@tom-dev`)
  - Admission Webhooks (`webhooks/`): Meera (`@meera-dev`), Sara (`@sara-dev`)
- **Escalation SLA:** Acknowledge admission webhook 5xx alerts within 15 minutes. If webhook failures risk blocking production pod scheduling, switch the `ValidatingWebhookConfiguration` `failurePolicy` to `Ignore` while investigating.
