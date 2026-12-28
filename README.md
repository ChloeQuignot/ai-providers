# @ai-for-dev/providers

Providers [Pi](https://pi.dev) pour la formation AI4Dev. Le paquet ajoute deux fournisseurs de modèles :

| Commande | Serveur |
|---|---|
| `/login ilaas-aristote` | https://llm.aristote.education |
| `/login albert` | https://albert.api.etalab.gouv.fr/v1 |

## Installation

```bash
pi install npm:@ai-for-dev/providers
```

## Utilisation

1. Lancez `pi`.
2. Tapez `/login ilaas-aristote` (ou `/login albert`) et collez votre clé API.
3. Choisissez un modèle avec `/model`.

La liste des modèles est lue sur le serveur (`GET /models`) avec votre clé. Elle se met à jour au démarrage, à l'ouverture de `/model` et après `/login`.

Vous pouvez aussi fournir la clé par variable d'environnement : `ILAAS_API_KEY` ou `ALBERT_API_KEY`.

## Changer d'URL

`ILAAS_ARISTOTE_BASE_URL` et `ALBERT_BASE_URL` remplacent l'URL par défaut.

## Réglages des modèles

`extensions/index.ts` contient, pour chaque serveur, une table des modèles connus : taille du contexte, sortie maximale, lecture d'images et gestion du raisonnement. Ces valeurs ont été mesurées sur les serveurs. Le raisonnement peut être :

- réglable par niveau : Pi propose `off`, `low`, `medium` et `high`, et envoie `enable_thinking` et `reasoning_effort` dans `chat_template_kwargs`. La table donne la valeur à envoyer pour chaque niveau, car chaque modèle a son vocabulaire (`xhigh` pour Qwen 3.8, `max` pour DeepSeek V4) ;
- activable (`toggle`) : le modèle ne sait que réfléchir ou non. Pi propose `off` et `high`, et passe par `chat_template_kwargs.enable_thinking` ;
- permanent (`always`) : Pi ne propose que `high` ;
- absent (`none`) : Pi n'envoie aucun paramètre de raisonnement.

Sur ILaaS (aristote), `qwen-3.8-27b` lit un niveau d'effort, mais le serveur répartit les requêtes entre plusieurs backend dont certains ignorent `reasoning_effort` : le niveau demandé n'a pas toujours l'effet attendu. `gemma-4-31b` ne connaît que `enable_thinking`. Les deux Mistral ne prennent aucun paramètre de raisonnement (`chat_template_kwargs` fait échouer la requête), et `mistral-small-4-119b` ignore silencieusement les images. `mistral-medium-latest` lit les images, mais cette instance le limite à 102 500 tokens de contexte.

Sur Albert (DINUM), `deepseek-v4-flash-0731` lit `reasoning_effort` avec le vocabulaire `low`, `high` et `max` (mesuré sur le même modèle chez GRICAD ; le modèle était indisponible sur Albert lors du mesurage). `gemma-4-31b-it` ne connaît que `enable_thinking`. `gpt-oss-120b` réfléchit toujours : ni `enable_thinking` ni `reasoning_effort: "none"` ne désactivent le raisonnement, et les tokens de raisonnement comptent dans le budget `max_tokens`. `ministral-3-8b-instruct-2512` lit les images et ne raisonne pas. `lightonocr-3-4b` est un modèle d'OCR et non un chat : il est masqué.

Les modèles d'embedding, de reranking et de transcription listés par les serveurs sont exclus (`mode` chez ILaaS, `type` chez Albert). Un modèle qui n'est pas dans la table reste utilisable. Il prend la taille de contexte donnée par le serveur (`max_model_len`, `max_input_tokens` ou `max_context_length`, 128 000 tokens à défaut) et 32 768 tokens de sortie, sans images ni raisonnement.

## Exporter un `models.json`

Certains outils lisent un `models.json` mais ne chargent pas d'extension. C'est le cas de trysquare, qui lance pi sans extension et relaie la clé lui-même. Pour eux, le paquet écrit ses deux fournisseurs au format de `~/.pi/agent/models.json` :

```bash
npm ci
npm run export-models -- chemin/vers/models.json   # sans chemin, le fichier sort sur stdout
```

L'export lit seulement la table de `extensions/index.ts`, sans appeler les serveurs : une même version du paquet écrit toujours le même fichier. Les modèles marqués `hidden` sont exclus, et un modèle sans `contextWindow` dans la table fait échouer l'export. Les clés restent des références (`$ILAAS_API_KEY`, `$ALBERT_API_KEY`) que pi lit dans l'environnement. `ILAAS_ARISTOTE_BASE_URL` et `ALBERT_BASE_URL` changent l'URL écrite, comme pour l'extension.

## Limites

- Un fournisseur déjà défini sous le même nom dans `~/.pi/agent/models.json` prend le dessus sur celui du paquet.
- La liste des modèles est mise en cache. Après un changement d'URL, elle se met à jour au prochain rafraîchissement (`/model` ou `/login`).

## Développement

```bash
npm ci
npm run typecheck
npm test
```

Les tests tournent hors ligne : un faux `pi` et un `fetch` simulé remplacent Pi et les serveurs.

## Publication

La publication reprend le fonctionnement de `@ai-for-dev/combo` :

1. Lancer le workflow `release-please` à la main. Il ouvre une pull request avec le `CHANGELOG.md` et la nouvelle version, calculés à partir des titres de commits (conventional commits).
2. Fusionner cette pull request, puis relancer `release-please`. Ce second passage crée le tag et la release GitHub.
3. La release déclenche `publish`, qui vérifie le code et envoie le paquet sur npm en mode « staged ».
4. Approuver la version depuis une machine qui peut répondre à la double authentification : `npm stage list`, puis `npm stage approve <id>`.

Le dépôt a besoin du secret `RELEASE_PLEASE` (un token GitHub qui peut écrire le contenu et les pull requests), et npm doit déclarer ce dépôt et `publish.yml` comme éditeur de confiance (trusted publisher) pour `@ai-for-dev/providers`.
