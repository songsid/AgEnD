---
section: Fixed
---
- Claude Code 2.1.334: when the workspace trust dialog would trust a whole git repository (an agent started in a subfolder of one), AgEnD now holds it for you on the dashboard instead of answering it. Before, a narrow terminal could accept it on its own. An agent whose folder is already trusted never sees this dialog, and a plain folder is still trusted automatically.
