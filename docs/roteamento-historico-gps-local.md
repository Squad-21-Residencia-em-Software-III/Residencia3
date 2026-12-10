# OSRM local para o histórico GPS

Este guia prepara um roteador veicular local para desenvolvimento e homologação. O backend continua sem roteamento histórico por padrão. A exceção HTTP aceita pelo código vale somente para `localhost`, `127.0.0.1` ou `::1` quando `NODE_ENV` não é `production`; produção continua exigindo HTTPS institucional e rejeita provedores públicos.

O arquivo OSM abaixo contém a malha viária pública do Nordeste, não posições de viagens. Guarde o PBF e os arquivos OSRM fora do repositório. Para reproduzir exatamente a mesma malha, registre a data do download e o SHA-256 do PBF junto ao ambiente de homologação.

## Preparar no Windows com Docker Desktop

Execute no PowerShell com o Docker Desktop iniciado:

```powershell
$osrmDataPath = Join-Path $env:LOCALAPPDATA 'Residencia3\osrm-historico-gps'
New-Item -ItemType Directory -Force -Path $osrmDataPath | Out-Null
Invoke-WebRequest `
  -Uri 'https://download.geofabrik.de/south-america/brazil/nordeste-latest.osm.pbf' `
  -OutFile (Join-Path $osrmDataPath 'nordeste-latest.osm.pbf')
Get-FileHash (Join-Path $osrmDataPath 'nordeste-latest.osm.pbf') -Algorithm SHA256

$osrmImage = 'ghcr.io/project-osrm/osrm-backend:v26.11.0'
$osrmMount = "type=bind,source=$osrmDataPath,target=/data"
docker pull $osrmImage
docker run --rm -t --mount $osrmMount $osrmImage `
  osrm-extract -p /opt/car.lua /data/nordeste-latest.osm.pbf
docker run --rm -t --mount $osrmMount $osrmImage `
  osrm-partition /data/nordeste-latest.osrm
docker run --rm -t --mount $osrmMount $osrmImage `
  osrm-customize /data/nordeste-latest.osrm
docker run --detach --name osrm-historico-gps `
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
