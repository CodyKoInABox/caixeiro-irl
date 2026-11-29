# Terceiros

Este diretório guarda bibliotecas servidas pelo próprio site, para o worker do mapa ficar na mesma origem. Os arquivos `.js` são o build ESM oficial; a extensão foi trocada de `.mjs` para `.js` porque o GitHub Pages entrega `.js` como JavaScript. O comentário de source map foi removido para não pedir um arquivo que não publicamos. O código não foi alterado além disso.

## MapLibre GL JS 6.20.0

- Site: https://maplibre.org/
- Código: https://github.com/maplibre/maplibre-gl-js
- Licença: BSD-3-Clause
- Arquivos: `maplibre-gl.js`, `maplibre-gl-worker.js`, `maplibre-gl.css`
- Texto completo: `LICENSE-MAPLIBRE.txt`

Copyright (c) 2023, MapLibre contributors. O pacote também inclui código de Mapbox GL JS até a v1.13 (BSD-3-Clause), glfx.js (MIT) e uma parte de d3-color (BSD-3-Clause). As três condições da BSD exigem manter o aviso de copyright, reproduzi-lo na documentação das redistribuições e não usar o nome MapLibre para endossar produtos derivados sem permissão. O software é fornecido "as is", sem garantia.

`setWorkerUrl` aponta para `maplibre-gl-worker.js` calculado com `import.meta.url`, então a página funciona tanto na raiz quanto num subdiretório como `/caixeiro-irl/`.

## OpenFreeMap

Os estilos do mapa não estão vendorizados. O navegador pede, em tempo de execução:

- https://tiles.openfreemap.org/styles/liberty
- https://tiles.openfreemap.org/styles/dark

OpenFreeMap (https://openfreemap.org/) publica esses estilos e os tiles. O uso pede atribuição visível ao OpenStreetMap e ao próprio estilo. Este projeto mostra "© OpenStreetMap contributors", o crédito do estilo OpenFreeMap e um link para corrigir o mapa.

## OpenStreetMap

Os dados geográficos, inclusive os lugares dos presets conferidos em fontes públicas e os POIs lidos na hora, vêm do OpenStreetMap e são licenciados sob a Open Database License (ODbL):

https://www.openstreetmap.org/copyright

A atribuição exigida, sempre visível no mapa, é "© OpenStreetMap contributors", com link para https://www.openstreetmap.org/fixthemap.

Photon (https://photon.komoot.io), Overpass e o OSRM público não estão vendorizados. São serviços consultados pelo navegador. As limitações de uso estão no README.
