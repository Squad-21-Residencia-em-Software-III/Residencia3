# OSRM local para o histórico GPS

Este guia prepara um roteador veicular local para desenvolvimento e homologação. O backend continua sem roteamento histórico por padrão. A exceção HTTP aceita pelo código vale somente para `localhost`, `127.0.0.1` ou `::1` quando `NODE_ENV` não é `production`; produção continua exigindo HTTPS institucional e rejeita provedores públicos.

O arquivo OSM abaixo contém a malha viária pública do Nordeste, não posições de viagens. Guarde o PBF e os arquivos OSRM fora do repositório. Para reproduzir exatamente a mesma malha, registre a data do download e o SHA-256 do PBF junto ao ambiente de homologação.

A imagem verificada é a versão `v5.27.1` (fixada por digest). O extrato Nordeste inclui Sergipe. Para cobrir apenas Sergipe e áreas limítrofes, gere um recorte OSM com vias e relações completas antes do processamento e valide percursos de fronteira antes de trocar a malha.

## Preparar no Windows com Docker Desktop

Execute no PowerShell com o Docker Desktop iniciado:

```powershell
$osrmDataPath = Join-Path $env:LOCALAPPDATA 'Residencia3\osrm-historico-gps'
New-Item -ItemType Directory -Force -Path $osrmDataPath | Out-Null
Invoke-WebRequest `
  -Uri 'https://download.geofabrik.de/south-america/brazil/nordeste-latest.osm.pbf' `
  -OutFile (Join-Path $osrmDataPath 'nordeste-latest.osm.pbf')
Get-FileHash (Join-Path $osrmDataPath 'nordeste-latest.osm.pbf') -Algorithm SHA256

$osrmImage = 'ghcr.io/project-osrm/osrm-backend@sha256:855614a38f464b0558a2ad6eaa7cb8c139f39887da9b38b485ce453c6e6e6124'
$osrmMount = "type=bind,source=$osrmDataPath,target=/data"
docker pull $osrmImage
docker run --rm -t --mount $osrmMount $osrmImage `
  osrm-extract -p /opt/car.lua /data/nordeste-latest.osm.pbf
docker run --rm -t --mount $osrmMount $osrmImage `
  osrm-partition /data/nordeste-latest.osrm
docker run --rm -t --mount $osrmMount $osrmImage `
  osrm-customize /data/nordeste-latest.osrm
docker run --rm --detach --name osrm-historico-gps `
  --publish 127.0.0.1:5000:5000 `
  --mount "$osrmMount,readonly" `
  $osrmImage osrm-routed --algorithm mld /data/nordeste-latest.osrm
```

Valide o processo usando somente coordenadas sintéticas:

```powershell
$rotaSintetica = 'http://127.0.0.1:5000/route/v1/driving/-37.0731,-10.9472;-37.0512,-10.9167?overview=false'
(Invoke-RestMethod -Uri $rotaSintetica).code
```

Para habilitar o backend local durante a homologação, configure antes de iniciá-lo:

```powershell
$env:NODE_ENV = 'development'
$env:HISTORICO_GPS_ROTEAMENTO_AUTORIZADO = 'true'
$env:HISTORICO_GPS_ROTEAMENTO_URL = 'http://127.0.0.1:5000'
```

O serviço recebe os pontos apenas pelo loopback da máquina onde o backend está rodando. Não troque o URL por um serviço público. Para implantação institucional, publique o OSRM dentro da rede autorizada com HTTPS e configure esse endereço; HTTP é recusado em produção. A rota estimada indica um caminho viário possível e não comprova o trajeto real.

Para parar o serviço local: `docker stop osrm-historico-gps`.

Referências: [instruções oficiais do OSRM para processar PBF e iniciar o servidor](https://github.com/Project-OSRM/osrm-backend) e [extrato OSM do Nordeste no Geofabrik](https://download.geofabrik.de/south-america/brazil/nordeste.html).


## Recorte pequeno para testar Aracaju

Para repetir somente os cenários sintéticos desta homologação, o recorte abaixo cobre os pontos usados pelo teste. Ele tem cerca de 14 MB. A área termina nos limites do retângulo e pode cortar rotas e relações próximas à borda. Use o extrato regional ou um recorte estadual completo para cobertura operacional.

```powershell
$qaOsm = Join-Path $osrmDataPath 'aracaju-qa.osm'
New-Item -ItemType Directory -Force -Path $osrmDataPath | Out-Null
curl.exe -fL 'https://api.openstreetmap.org/api/0.6/map?bbox=-37.084,-10.954,-37.043,-10.909' -o $qaOsm
Get-FileHash $qaOsm -Algorithm SHA256
```

Para processar esse recorte, substitua `nordeste-latest.osm.pbf` por `aracaju-qa.osm` no `osrm-extract` e `nordeste-latest.osrm` por `aracaju-qa.osrm` nas etapas seguintes. Use somente a malha pública como entrada da preparação. As coordenadas dos testes são sintéticas.

## Homologação isolada

Com o PostgreSQL descartável `frotas_teste` migrado e a role restrita provisionada conforme o workflow de CI, execute de `src/backend` com o OSRM local configurado acima:

```powershell
$env:ROTEIRO_ADM_POSTGRES_TESTS = '1'
$env:ROTEIRO_SVO_POSTGRES_TESTS = '1'
$env:MAPAS_SVO_ATIVOS = 'true'
npx vitest run src/tests/roteiroAdministrativoPostgres.test.ts src/tests/roteiroSvoPostgres.test.ts src/tests/historicoGpsRoteamento.test.ts --no-file-parallelism
```

O endpoint autorizado atende tanto o planejamento ADM/SVO quanto o histórico. O planejamento usa `/route`. No histórico, `/match` reconstrói amostras elegíveis e `/route` estima um caminho possível. Quando o endpoint autorizado falha, o planejamento pode preservar os pontos com distância aproximada e sem geometria, sem consultar o roteador público como fallback. Com o histórico desligado, o planejamento conserva a configuração anterior.

## Implantação a partir do Render

| Opção | Custos e operação |
| --- | --- |
| OSRM institucional em VM existente | Recomendado se houver capacidade aprovada. O software não tem cobrança por chamada. A instituição assume processamento, armazenamento, TLS, monitoramento e operação. A latência depende da localização e da conectividade com o backend Render. |
| Serviço dedicado em infraestrutura aprovada | Isola CPU e RAM. No Render, os serviços privados começam em 0,5 CPU e 512 MB. O plano gratuito de web service tem 0,1 CPU e 512 MB, suspensão por inatividade e restrições de rede privada. A capacidade depende de medição com a malha real. |
| Roteador público | Reservado a testes sintéticos isolados. Excluído do histórico operacional por privacidade. |

Prepare a malha fora da instância de serviço, publique junto com a versão da imagem e guarde o SHA-256 do PBF. Use `osrm-routed --algorithm mld` atrás de um proxy HTTPS com certificado válido. Restrinja a origem da conexão ao backend por conectividade privada ou controle de entrada aprovado. Suprima URLs e seus parâmetros nos logs e retenha apenas métricas agregadas. Meça RAM, disco, taxa de erros e latência com Route e Match sob concorrência antes de escolher o plano. Atualize a malha em paralelo, valide um percurso sintético e troque a versão da malha de forma reversível.

Defina `HISTORICO_GPS_ROTEAMENTO_AUTORIZADO=true` e `HISTORICO_GPS_ROTEAMENTO_URL=https://<host-autorizado>/<prefixo-opcional>` no backend. A autorização institucional e a conectividade do Render são pré-requisitos. O timeout do histórico é de até 3,5 s por chamada, limitado pelo orçamento derivado de `REQUEST_TIMEOUT_MS`. O histórico limita cada consulta a oito chamadas de até 50 pontos e 30 chamadas por minuto por processo. O planejamento também usa `MAPAS_ORCAMENTO_MS` e `MAPAS_CACHE_ENTRADAS`. Para desativar o histórico, defina `HISTORICO_GPS_ROTEAMENTO_AUTORIZADO=false`.

[Planos de computação](https://render.com/docs/compute-plans) · [Preços](https://render.com/pricing) · [Serviços privados](https://render.com/docs/private-services) · [Restrições do plano gratuito](https://render.com/docs/free)
