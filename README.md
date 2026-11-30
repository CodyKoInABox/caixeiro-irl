# Caixeiro viajante em mapas reais

Fork de [sortphy/caixeiro](https://github.com/sortphy/caixeiro) por CodyKoInABox. A página original desenhava uma cidade procedural e um exemplo fixo A–D. Esta versão abre um mapa de ruas, começa em Manhattan e deixa o algoritmo de colônia de formigas correr sobre lugares reais.

O projeto original da disciplina de IA do Prof. Ney foi feito pela equipe Sortphy: Maruan Biasi, Icaro Botelho, Gustavo Martins, Thiago Saraiva e Ricardo Falcão. A demonstração procedural continua em [sortphy.github.io/caixeiro](https://sortphy.github.io/caixeiro/).

## O que a página faz

- Abre em Nova York (Manhattan, centro próximo de longitude -73,9855 e latitude 40,758, zoom 12). Dá para arrastar e aproximar qualquer lugar do mundo.
- Pontos vêm de presets em `data/presets/`, de um clique no mapa, de um arraste, de um sorteio na área visível ou de POIs reais (cafés, escolas, museus e outros) pedidos ao Overpass.
- A distância é sempre pela rua. A malha viária do OpenStreetMap entra e um A* faz o papel de GPS entre cada par; a colônia de formigas escolhe a ordem em cima dessas distâncias. As formigas e as arestas seguem a polilinha da rua. Não há medida em linha reta: se a malha e o OSRM falharem, a simulação não roda. Enquanto a malha é montada, as ruas e cada rota calculada aparecem sendo desenhadas sobre o mapa, com um aviso da etapa atual.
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

Presets, clique, arraste, sorteio e o algoritmo rodam no navegador. A distância depende da rede, porque só existe pelas ruas. Sem rede:

- os tiles do OpenFreeMap não desenham o mapa e a faixa de erro do mapa aparece;
- a busca (Photon), os POIs (Overpass), a malha viária (Overpass) e o OSRM falham com um aviso, e o restante da página continua;
- a distância tenta a malha e, depois, o OSRM. Se os dois falharem ou não cobrirem todos os pares, a simulação não roda e a barra mostra “indisponível”. A barra de estado mostra essa ordem.

## Limites dos serviços públicos

Cada consulta parte de uma ação sua. Não há autocomplete.

- **OpenFreeMap** entrega os estilos `liberty` e `dark` e os tiles. O crédito “© OpenStreetMap contributors”, o crédito do estilo e o link para corrigir o mapa ficam sempre visíveis.
- **Photon** (`https://photon.komoot.io`) só é chamado na busca explícita, com espera de cerca de 400 ms e no mínimo 3 caracteres. O resultado move a câmera e não cria um ponto.
- **Overpass** (overpass-api.de, lz4.overpass-api.de e overpass.kumi.systems) recebe um POST por clique, numa área de no máximo cerca de 50 km de lado, com tempo limite de 12 s. Uma resposta válida, mesmo vazia, fica em memória e em `localStorage` por 30 minutos. Um HTTP 200 com `remark` de erro e sem lugar útil, ou um corpo que não é JSON, não entra no cache e aparece como falha. Se a área estiver grande demais ou o serviço falhar, o aviso sugere o preset ou o sorteio. O próximo clique tenta o endpoint seguinte. Há instâncias públicas que só cobrem um país ou que recusam o navegador; elas ficam de fora para não parecer que o bairro não tem lugares.
- **Malha viária (Overpass)**. Com “Ruas”, a página pede as vias de veículo (`highway` de carro, sem calçada, ciclovia ou acesso privado) com `out geom`, na caixa que envolve os pontos mais uma margem, com lado de até cerca de 3,2 km. O resultado fica em memória e em `localStorage` por 2 horas. Cada trecho vira uma aresta com comprimento em metros. Mão única explícita, rotatória e `motorway` seguem um sentido só. O A*, em JavaScript puro, liga cada ponto ao nó de rua mais próximo e devolve o caminho. A matriz é simétrica: a distância de uma aresta é a média dos dois sentidos legais, e o desenho guarda a polilinha. Um ponto a mais de cerca de 420 m da malha não tem caminho próprio: os pares dele ficam sem distância pela malha, e o OSRM precisa cobri-los. O cálculo cede o fio de vez em quando para o mapa continuar a se mover, e a barra mostra o progresso. Se a área for maior, a resposta vier vazia, passar de cerca de 8 mil vias ou o Overpass falhar (HTTP 502, timeout ou `remark`), a página não trata isso como sucesso.
- **OSRM** (`https://router.project-osrm.org`) entra quando a malha não pode ser usada. É o servidor público de demonstração, perfil de carro. A matriz usa a Table API e a geometria de cada ligação usa a Route API, com no máximo cerca de um pedido por segundo e cache de sessão. Até 12 pontos as geometrias são pedidas antes da colônia; acima disso, o restante chega quando a formiga vai percorrer a aresta. Se o OSRM também falhar, a simulação não roda. A barra mostra “ruas (malha OSM)”, “ruas via OSRM” ou “indisponível”, com a ordem que foi tentada.

Esses serviços podem recusar, atrasar ou mudar o resultado. Eles não fazem parte do deploy estático.

## Licenças e atribuição

- Este fork segue a licença MIT do projeto Sortphy, no arquivo `LICENSE`.
- MapLibre GL JS 6.20.0 está em `vendor/` sob BSD-3-Clause. O texto e as licenças embutidas (Mapbox GL JS até 1.13, glfx.js e d3-color) estão em `vendor/LICENSE-MAPLIBRE.txt` e `vendor/THIRD_PARTY.md`.
- Os dados do mapa são © OpenStreetMap contributors, sob a [Open Database License](https://www.openstreetmap.org/copyright). Para corrigir um erro no mapa: [openstreetmap.org/fixthemap](https://www.openstreetmap.org/fixthemap).
- Os estilos e tiles vêm do [OpenFreeMap](https://openfreemap.org/).

## Testes

`npm test` roda `node --test` sem instalar dependências. Além do ACO na matriz clássica, cobre o A* (menor caminho, grafo desconexo e mão única), a montagem do grafo a partir de um fixture OSM, a matriz viária e o ACO em cima dessa matriz. O fixture `tests/fixtures/midtown-roads.json` é um recorte © OpenStreetMap contributors (ODbL) de vias de veículo em Midtown, só para teste. A página em execução continua pedindo a malha ao Overpass.

O script `tests/browser/verify.mjs` abre a página num Chromium (Playwright) e percorre o mapa, a busca, o clique, o arraste, o sorteio, a simulação, o aviso de desempenho, a troca de preset, o reinício, a queda do OSRM, o tema e o layout estreito. Em seguida confere as ruas: polilinha em vez de reta, formiga sobre a linha, aviso da fonte e a queda para OSRM e para a simulação indisponível. Ele não entra no `npm test`.
