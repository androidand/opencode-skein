## ADDED Requirements

### Requirement: The model picker offers to attach to a skein worker

The model picker SHALL offer to attach to a running skein worker on the selected model's host.

#### Scenario: Host held by a worker

- **WHEN** the user selects a model on a host where a skein worker is running
- **THEN** the picker offers "Attach" for that worker and "Use this model anyway"

#### Scenario: No worker

- **WHEN** no running worker uses the host, or skein has no registry
- **THEN** selecting the model behaves as before
