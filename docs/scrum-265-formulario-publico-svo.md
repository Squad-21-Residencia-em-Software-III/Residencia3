# SCRUM-265 — Formulário Público SVO e Tela de Protocolo

Entrega frontend do portal público `/solicitar-svo` e da tela de protocolo/credencial, integrada ao contrato de criação externa (`SCRUM-264`), ao sistema de credenciais de acompanhamento (`SCRUM-266`/`267`), ao seletor de mapa com fallback manual (`SCRUM-277`) e à guarda de isolamento de acesso (`SCRUM-272`).

---

## 1. Arquitetura e Componentes

- **Rota (`/solicitar-svo`):** registrada em `src/frontend/src/routes/index.tsx` dentro de `RotaComRecurso (portalSvo)` → `PublicLayout` → `RotaPortalSvo`.
- **Layout público compartilhado (`PublicLayout.tsx` + `BotaoAcessibilidade.tsx`):**
  - Barra superior institucional reutilizando o padrão `h-14 bg-sidebar` com `/assets/logo.png`, navegação limpa (`Solicitar SVO`, `Acompanhar`, `Contatos` abrindo `<Modal>` sem sair do formulário e `Portal FSPH`).
  - Botão flutuante circular de acessibilidade no canto inferior direito (`48×48px`, `aria-label="Acessibilidade"`).
  - Contatos e links oficiais da FSPH no modal e no rodapé:
    - Site oficial: `https://fsph.se.gov.br/`
    - SIC / e-SIC: `https://fsph.se.gov.br/transparencia/sic-esic`
    - Endereço: `Av. Prof. José Bonifácio Fortes Neto, 400 – Capucho, Aracaju/SE`
    - Telefone: `(79) 3234-6070`
    - Ouvidoria: `ouvidoria.fsph@fsph.se.gov.br`
- **Formulário em 3 etapas (`SolicitarSvoPage.tsx` + `solicitacaoExternaForm.ts`):**
  - Visualizador horizontal de andamento (`1 ─── 2 ─── 3`) acima de um único `<Card>`.
  - **Etapa 1 — Solicitante:** `PESSOA_FISICA` / `INSTITUICAO`, `nome_instituicao` condicional, seletor documental exclusivo para `INSTITUICAO` (`CNPJ da instituição` numérico/alfanumérico ou `CPF do representante`, limpando valores incompatíveis ao alternar — `SCRUM-411`), `nome_solicitante`, `cpf_solicitante` ou `cnpj_solicitante` (máscara + validação de dígitos verificadores), `telefone_solicitante` (máscara), `email_solicitante`.
  - **Etapa 2 — Falecido e Local:** `nome_falecido`, `documento_falecido` *(opcional)*, `<SeletorLocalMapa modoPublico exibicaoMapa="aberto" operacao="SVO" />` com degradação 100% manual quando mapas ou CEP falham/estão desligados, alerta contextual quando ponto fica fora de Sergipe (sem bloquear envio), `numero_imovel` / `sem_numero_imovel` mutuamente exclusivos, `complemento_ocorrencia` *(opcional)* e `ponto_referencia` *(opcional)*.
  - **Etapa 3 — Ocorrência e Envio:** `data_hora_ocorrencia` (nunca futura, convertida para ISO com fuso), `descricao_ocorrencia`, `informacoes_medicas` *(opcional)*, aviso de atendimento 24h sujeito a triagem (sem prometer equipe enviada) e ciência explícita do aviso de privacidade (`VERSAO_AVISO_PRIVACIDADE`).
  - **Honeypot (`website_hp`):** oculto visualmente e de tecnologias assistivas (`tabIndex={-1}`, `autoComplete="off"`, `aria-hidden="true"`), omitido do JSON quando vazio para compatibilidade com o `strictObject` atual da `SCRUM-264` até o merge da `SCRUM-271`.
- **Tela de Protocolo (`ComprovanteProtocoloSvo.tsx`):**
  - Renderizada exclusivamente após confirmação `201`/`200` do servidor.
  - Exibe protocolo, segredo mascarado (mostrar/ocultar + copiar), link limpo de `/acompanhar` (clicável e copiável, nunca contendo protocolo ou segredo na URL), aviso de segurança e ação para nova solicitação.

---

## 2. Idempotência, Resiliência e Isolamento de Sessão

- **Cliente HTTP (`solicitacaoExternaApi.criar`):** envia `POST /api/solicitacoes-svo/externas` com `publicoComSessaoOpcional: true` (`credentials: 'omit'`, `cache: 'no-store'`, zero chamadas a `/api/auth/refresh` para visitantes anônimos).
- **Chave e prova de tentativa:** `Idempotency-Key` (`svo-<uuid>`) e `X-Prova-Tentativa` (32 bytes aleatórios do CSPRNG em Base64URL = 43 caracteres) geradas uma vez por intenção de envio e mantidas exclusivamente em memória.
- **Falha ambígua (queda de rede, timeout ou 5xx):** preserva chave + prova durante a janela de 15 minutos e apresenta botão explícito **"Verificar envio"**, repetindo o mesmo `POST` sem duplicar chamado. Editar qualquer campo invalida a tentativa anterior para evitar `409 CONFLITO_IDEMPOTENCIA`.
- **Coordenação com `RotaPortalSvo`:** consome `usePortalSvo()` para respeitar `bloqueadoParaEnvio` sem descartar rascunho digitado e chama `revalidarPermissoes()` caso o servidor responda `403 USAR_FLUXO_INTERNO_SVO`.
- **Zero PII/segredo persistido:** nenhum dado do formulário ou credencial é gravado em `localStorage`, `sessionStorage`, query string ou cache.

---

## 3. Dependências e Próximos Passos
- **`SCRUM-271`:** proteção contra abuso e remoção de `website_hp` no middleware antes do `strictObject`.
- **`SCRUM-273` / `SCRUM-296`:** homologação integrada ponta a ponta e autorização institucional para ativação das feature flags (mantidas desligadas por padrão em `.env.example`).
