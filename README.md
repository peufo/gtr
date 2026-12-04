# gtr

Un petit serveur local qui affiche dans une page web les branches, les worktrees et les sessions Claude Code d'un repo, et qui envoie des ordres simples à ces sessions.

```
gtr [repo=./] [options]

  --session-id <uuid>   Session principale (sinon : à choisir dans la page)
  --port <n>            Port (défaut 7420, ou un port libre)
  --depth <n>           Commits affichés sous la base commune avec main (défaut 3)
  --no-open             Ne pas ouvrir le navigateur
```

## Ce que montre la page

- **Le graphe** de toutes les branches locales et des worktrees détachés. Sa racine est placée `--depth` commits sous le point commun de toutes les branches avec `main` : les branches qui partent de `main` sans hériter de `dev` restent visibles.
- **La branche principale**, celle où travaille la session principale (souvent `dev`), en couleur d'accent. Sa ligne de premiers parents est en trait épais.
- **Les worktrees** : branche, avance et retard sur la branche principale, fichiers modifiés, et les sessions Claude qui y travaillent avec leur état (occupée, en attente, disponible), leur dernière réponse et les messages pas encore livrés.
- **Les sessions** : sans `--session-id`, la page propose les sessions vivantes du repo, puis les récentes fermées.

## Les ordres

Clique sur l'étiquette d'un worktree dans le graphe, ou sur les boutons de sa carte :

| Ordre | Envoyé à |
|---|---|
| Intègre dans `<principale>` | la session principale |
| Supprime (avec confirmation) | la session principale |
| Rebase sur `<principale>` | la session qui travaille dans le worktree |
| Message… (texte libre) | n'importe quelle session vivante |

« Intègre » d'un worktree demande aussi, une fois l'intégration faite, d'archiver dans Claude Desktop les sessions qui y travaillaient, puis de supprimer le worktree et sa branche. Le texte reste modifiable avant l'envoi. Les branches sans worktree ont aussi « Intègre » et « Supprime ».

## Ouvrir

Le bouton « Ouvrir ▾ » d'une carte de worktree, d'une session, ou l'étiquette d'un worktree dans le graphe, ouvre le worktree dans VS Code ou une session là où elle tourne :

| Session | Claude Desktop | VS Code | Terminal |
|---|---|---|---|
| vivante | si elle tourne dans Desktop | si elle tourne dans VS Code | non (on ne sait pas ramener un onglet) |
| fermée | si Desktop la connaît et ne l'a pas archivée | reprise dans le dossier | `claude --resume` dans Ghostty, sinon Terminal.app |

Une session vivante ne s'ouvre jamais dans une autre application : deux processus écriraient le même transcript. Le menu grise ce qui n'est pas possible et dit pourquoi.

gtr lance pour cela `open` (macOS) avec `claude://code/continue?session=local_…` pour Desktop et `vscode://anthropic.claude-code/open?session=…` pour l'extension VS Code. Il trouve l'id Desktop d'une session dans le registre des sessions, ou dans `~/Library/Application Support/Claude/claude-code-sessions/`. Le serveur n'ouvre que ce que l'état liste : un worktree connu ou une session connue, jamais un chemin ou une commande venus de la page.

## Comment le message arrive dans la session

Claude Code n'a pas de commande pour écrire dans une session ouverte. gtr passe par un mod, `gtr-bridge` (dossier `mod/`) :

1. le serveur ajoute le message à `~/.claude/tree/inbox/<session-id>.jsonl` ;
2. dans chaque session, le mod relève cette boîte toutes les 1,5 s. Il la renomme avant de la lire, ce qui évite toute course avec le serveur, puis soumet chaque message comme si tu l'avais tapé. Si la session est occupée, le message attend la fin du tour ;
3. le mod publie aussi l'état de la session dans `~/.claude/tree/state/<session-id>.json`. Si ce fichier manque, ou s'il a plus d'une minute, la page affiche « mod absent ».

L'API des mods est en accès anticipé et peut changer d'une version de Claude Code à l'autre.

## Installation

```bash
bun link                                      # installe la commande gtr dans ~/.bun/bin
ln -s "$PWD/mod" ~/.claude/skills/gtr-bridge  # le mod, chargé par les nouvelles sessions
```

Les sessions déjà ouvertes ne chargent le mod qu'au redémarrage (`claude --resume <id>`).

## Sécurité

Le serveur n'écoute que sur `127.0.0.1` et refuse tout autre en-tête `Host`, pour parer au DNS rebinding. Les requêtes POST exigent un jeton tiré au démarrage et inscrit dans la page : un autre site ouvert dans le navigateur ne peut donc pas injecter de prompt dans tes sessions.

## Développer

```bash
bun src/cli.ts <repo> --no-open
bunx tsc -p .                 # type-check du serveur
claude plugin validate mod    # le mod
```
