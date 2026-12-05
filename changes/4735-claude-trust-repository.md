---
section: Fixed
---
- Claude Code 2.1.334: when the workspace trust dialog would trust a whole git repository (an agent started in a subfolder of one), AgEnD now leaves the choice to you instead of answering it. Before, a narrow terminal could accept it on its own. The notice says what accepting means and to choose in the agent's pane on the host; there is no dashboard button for it. An agent whose folder is already trusted never sees this dialog, and a plain folder is still trusted automatically.
