# Model Picker Grouping

## ADDED Requirements

### Requirement: A provider's group lists all of its models

The model picker SHALL list every model of a provider that is not deprecated in that provider's group, whether or not the model is also listed under Favorites or Recent.

#### Scenario: Recently used model

- **WHEN** a provider has two models, one of them is in Recent, and the picker is open with an empty search
- **THEN** the provider's group shows both models, and Recent shows the used one

#### Scenario: Favorite model

- **WHEN** a provider has two models, one of them is a favorite, and the picker is open with an empty search
- **THEN** the provider's group shows both models, and Favorites shows the favorite

#### Scenario: Search

- **WHEN** a search is typed that matches a model in Recent
- **THEN** that model is listed once

### Requirement: Shortcut rows show only known details

A Favorites or Recent row SHALL show the provider name, followed by the fit verdict only when the host has reported one.

#### Scenario: No fit verdict

- **WHEN** the host has no fit verdict for a model in Recent
- **THEN** its row shows the provider name with nothing after it
