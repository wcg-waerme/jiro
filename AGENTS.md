# Working on Jiro

Use English for code, comments, commits and documentation. Follow the module layout and naming conventions in CLAUDE.md.

## Before changing a feature

- Find the nearest working interaction and trace it from the component through its model to Jira. Check shared components, helpers and existing tests before introducing an alternative.
- Extend a component with a small option, slot or callback when its interaction and accessibility contract stays the same. Keep product rules and access checks close to the owning feature. Extract a shared module when another real use case needs the same behavior.
- Keep pages focused on composition. Give keyboard navigation, selection, editing, synchronization and permission decisions clear owners. Separate independently testable behavior as a file grows. Avoid pass-through layers, duplicate mobile implementations and generic abstractions for hypothetical uses.
- Use the same interaction patterns across Jira and future Atlassian integrations. Keep product-specific API shapes in adapters. A View maps to a Jira filter and a Space to a Jira project. Favorites and personal ordering belong to the individual.

## Verification

- Exercise affected callers, especially when reusing a module across touch and keyboard workflows. Use synthetic data with the fake Jira. Include unavailable permissions and stale responses for changes that affect access.
- Run the relevant tests and type checks. The source size test in the build prevents large existing files from growing and catches new oversized files. Split by responsibility and lower legacy allowances as files shrink. Do not satisfy the check by compressing code or moving unrelated lines into a catch-all file.
- Keep credentials, deployment details, customer data and recordings out of the repository. Treat live writes as a separate, explicitly authorized operation.
