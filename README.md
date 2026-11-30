# Caixeiro viajante em mapas reais

Fork de [sortphy/caixeiro](https://github.com/sortphy/caixeiro) por CodyKoInABox. A página original desenhava uma cidade procedural e um exemplo fixo A–D. Esta versão abre um mapa de ruas, começa em Manhattan e deixa o algoritmo de colônia de formigas correr sobre lugares reais.

O projeto original da disciplina de IA do Prof. Ney foi feito pela equipe Sortphy: Maruan Biasi, Icaro Botelho, Gustavo Martins, Thiago Saraiva e Ricardo Falcão. A demonstração procedural continua em [sortphy.github.io/caixeiro](https://sortphy.github.io/caixeiro/).

## O que a página faz

- Abre em Nova York (Manhattan, centro próximo de longitude -73,9855 e latitude 40,758, zoom 12). Dá para arrastar e aproximar qualquer lugar do mundo.
- Pontos vêm de presets em `data/presets/`, de um clique no mapa, de um arraste, de um sorteio na área visível ou de POIs reais (cafés, escolas, museus e outros) pedidos ao Overpass.
- A distância padrão é a linha reta, calculada no navegador com haversine (raio 6371 km). A opção “Ruas” pede a matriz ao OSRM público e, no fim, a geometria só da melhor rota.
- Até 100 pontos. A partir de 16, um aviso explica que muitas arestas pesam no navegador. A ação não é bloqueada.
- A simulação mantém a roleta, a evaporação, o depósito, o reforço da melhor rota e a velocidade máxima do algoritmo original. As arestas usam ids opacos, sem hífen, e uma chave ordenada.

## Como abrir

Não há backend nem etapa de build. Os scripts são módulos nativos (`type="module"`) e todos os caminhos são relativos, inclusive num subdiretório como `/caixeiro-irl/`.

Na raiz do repositório:

```bash
npm test
npm run serve
```

O servidor de desenvolvimento escuta em `http://127.0.0.1:4173/`. Outra forma, sem o `package.json`:

```bash
python3 -m http.server 4173
```

Abra o endereço no navegador. `file://` não serve: o worker do mapa precisa de `http` ou `https`.

No GitHub Pages, o arquivo `.nojekyll` evita que o Jekyll descarte pastas como `vendor/`. Publique a raiz do repositório. Se o site ficar em `https://usuario.github.io/caixeiro-irl/`, os módulos relativos continuam resolvendo dentro dessa pasta.

## Sem rede

Presets, clique, arraste, sorteio, haversine e o algoritmo rodam no navegador. Sem rede:

- os tiles do OpenFreeMap não desenham o mapa e a faixa de erro do mapa aparece;
- a busca (Photon), os POIs (Overpass) e as ruas (OSRM) falham com um aviso, e o restante da página continua;
- a opção “Ruas” volta sozinha para a linha reta.

## Limites dos serviços públicos

Cada consulta parte de uma ação sua. Não há autocomplete.

- **OpenFreeMap** entrega os estilos `liberty` e `dark` e os tiles. O crédito “© OpenStreetMap contributors”, o crédito do estilo e o link para corrigir o mapa ficam sempre visíveis.
- **Photon** (`https://photon.komoot.io`) só é chamado na busca explícita, com espera de cerca de 400 ms e no mínimo 3 caracteres. O resultado move a câmera e não cria um ponto.
- **Overpass** (overpass-api.de, lz4.overpass-api.de e overpass.kumi.systems) recebe um POST por clique, numa área de no máximo cerca de 50 km de lado, com tempo limite de 12 s. Uma resposta válida, mesmo vazia, fica em memória e em `localStorage` por 30 minutos. Um HTTP 200 com `remark` de erro e sem lugar útil, ou um corpo que não é JSON, não entra no cache e aparece como falha. Se a área estiver grande demais ou o serviço falhar, o aviso sugere o preset ou o sorteio. O próximo clique tenta o endpoint seguinte. Há instâncias públicas que só cobrem um país ou que recusam o navegador; elas ficam de fora para não parecer que o bairro não tem lugares.
- **OSRM** (`https://router.project-osrm.org`) é o servidor público de demonstração, perfil de carro. A matriz usa a Table API; a geometria usa a Route API só para a melhor rota, com cache por hash dos pontos e no máximo cerca de um pedido por segundo. Células vazias caem na linha reta. Se o serviço inteiro falhar, a simulação inteira usa haversine e a barra de estado mostra “linha reta”.

Esses serviços podem recusar, atrasar ou mudar o resultado. Eles não fazem parte do deploy estático.

## Licenças e atribuição

- Este fork segue a licença MIT do projeto Sortphy, no arquivo `LICENSE`.
- MapLibre GL JS 6.20.0 está em `vendor/` sob BSD-3-Clause. O texto e as licenças embutidas (Mapbox GL JS até 1.13, glfx.js e d3-color) estão em `vendor/LICENSE-MAPLIBRE.txt` e `vendor/THIRD_PARTY.md`.
- Os dados do mapa são © OpenStreetMap contributors, sob a [Open Database License](https://www.openstreetmap.org/copyright). Para corrigir um erro no mapa: [openstreetmap.org/fixthemap](https://www.openstreetmap.org/fixthemap).
- Os estilos e tiles vêm do [OpenFreeMap](https://openfreemap.org/).

## Testes

`npm test` roda `node --test` em `tests/geo.test.js` e `tests/aco.test.js`: haversine Nova York–Filadélfia, chave de aresta ordenada e o ACO numa matriz de 4 cidades cujo ótimo também é calculado por força bruta. Não instala dependências.

O script `tests/browser/verify.mjs` abre a página num Chromium (Playwright) e percorre o mapa, a busca, o clique, o arraste, o sorteio, a simulação, o aviso de desempenho, a troca de preset, o reinício, a queda do OSRM, o tema e o layout estreito. Ele não entra no `npm test`.
