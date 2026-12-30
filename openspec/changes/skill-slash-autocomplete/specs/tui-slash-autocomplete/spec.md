## ADDED Requirements

### Requirement: Skills are discoverable from the slash autocomplete

The TUI slash autocomplete SHALL offer skill commands once the user has typed text after `/`.

#### Scenario: Typing a skill name

- **WHEN** a skill named `start` is installed and the user types `/sta`
- **THEN** `/start:skill` is offered and selecting it inserts `/start `

#### Scenario: Bare slash

- **WHEN** the user has typed only `/`
- **THEN** no skill is listed

#### Scenario: Name taken by a built-in

- **WHEN** a skill shares its name with a built-in slash command or alias
- **THEN** only the built-in is listed
