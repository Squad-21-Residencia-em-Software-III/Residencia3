# SCRUM-411 — CPF/CNPJ no Portal Externo SVO e Detalhes Protegidos na Triagem

Documentação técnica, inventário de dados pessoais/sensíveis, matriz de acesso, política de retenção e contrato de API da melhoria **SCRUM-411** sobre o portal externo SVO (`/solicitar-svo`) e a triagem interna (`/solicitacoes`).

---

## 1. Resumo das Alterações

1. **Identificação no portal `/solicitar-svo` (`PESSOA_FISICA` e `INSTITUICAO`):**
   - **Pessoa física (`PESSOA_FISICA`):** exige `cpf_solicitante` válido (11 dígitos); rejeita `cnpj_solicitante` e `nome_instituicao`.
   - **Instituição (`INSTITUICAO`):** exige `nome_instituicao` (2–180 caracteres), `nome_solicitante`, `telefone_solicitante`, `email_solicitante` (responsável operacional pelo chamado) e **exatamente um** identificador documental: `cpf_solicitante` (CPF do representante) **OU** `cnpj_solicitante` (CNPJ da instituição).
   - **Minimização (LGPD art. 6º, III):** informar ambos simultaneamente é rejeitado (`400`) enquanto não houver finalidade operacional documentada e aprovada pela FSPH que justifique coleta adicional.
   - **Distinção de titularidade:** a interface distingue explicitamente `CPF do solicitante`, `CPF do representante`, `CNPJ da instituição` e `Documento do falecido (opcional)`. Ao alternar tipo de solicitante ou tipo de documento, os valores incompatíveis são limpos imediatamente e campos ocultos nunca são enviados no JSON.

2. **Validação de CPF e CNPJ (numérico legado e alfanumérico vigente desde jul/2026):**
   - **Servidor como autoridade:** validação executada no frontend (feedback imediato) e reafirmada no backend (`src/backend/src/utils/documentosSvo.ts` + `solicitacaoSvoExternaSchemas.ts`) e nas constraints do PostgreSQL.
   - **Normalização segura:** preserva zeros iniciais; remove somente separadores padrão (`.` `-` `/` espaços); converte apenas letras ASCII (`a-z`) para maiúsculas no CNPJ sem expandir caracteres Unicode; rejeita caracteres indevidos, acentos e letras nos dígitos verificadores.
   - **Algoritmo oficial CNPJ alfanumérico (IN RFB nº 2.229/2024):**
     - 12 posições alfanuméricas (`[0-9A-Z]`: 8 de raiz + 4 de ordem) + 2 dígitos verificadores estritamente numéricos (`[0-9]`).
     - Valor de conversão por caractere: `charCodeAt(0) - 48` (`'0'`=0 .. `'9'`=9, `'A'`=17 .. `'Z'`=42).
     - Módulo 11 com pesos `[5,4,3,2,9,8,7,6,5,4,3,2]` (DV1) e `[6,5,4,3,2,9,8,7,6,5,4,3,2]` (DV2); resto `< 2` gera `0`, caso contrário `11 - resto`.
     - Rejeita sequências numéricas repetidas (`^([0-9])\1{13}$`) e raiz/ordem zerada (`^0{12}`).
   - **Limite da validação:** a verificação é exclusivamente sintática e matemática (formato + dígitos verificadores). **Não** realiza consulta paga ou gratuita à Receita Federal nem certifica situação cadastral ou autenticidade de identidade.

3. **Detalhe protegido sob demanda na triagem (`DrawerTriagemSvo` + `triagemExternaSvoService`):**
   - `GET /api/solicitacoes-svo/:id/detalhes-externos` (sob demanda, `Cache-Control: private, no-store`, `Pragma: no-cache`, auditado com `CONSULTOU_DETALHES_EXTERNOS_SVO id=<id>`) retorna os dados necessários à triagem com **documentos mascarados por padrão**:
     - Solicitante: `tipo_solicitante`, `nome_instituicao`, `nome_solicitante`, `telefone_solicitante`, `email_solicitante`, `documento_solicitante` (`{ tipo: 'CPF' | 'CNPJ', titular: 'SOLICITANTE' | 'REPRESENTANTE_INSTITUICAO' | 'INSTITUICAO', valor_mascarado }`).
       - Máscara CPF: `***.456.789-**` (oculta os 3 primeiros dígitos e os 2 DVs).
       - Máscara CNPJ: `**.***.XXX/XXXX-**` (oculta os 5 primeiros caracteres da raiz e os 2 DVs).
     - Falecido: `nome_falecido`, `documento_falecido_mascarado`, `possui_documento_falecido`.
     - Ocorrência e localização: `data_hora_ocorrencia`, `descricao_ocorrencia`, `local_ocorrencia`, `local_lat`, `local_lng`, `latitude_ocorrencia`, `longitude_ocorrencia`, `fora_area_cobertura`, `numero_imovel`, `sem_numero_imovel`, `complemento_ocorrencia`, `ponto_referencia`.
     - Dados médicos (sensíveis — LGPD art. 11): **não** são retornados por padrão; envia apenas o indicador booleano `possui_informacoes_medicas`.
     - Controle/conferência: `versao_aviso_privacidade`, `versao_dados`, `versao_conferida`.
   - `POST /api/solicitacoes-svo/:id/detalhes-externos/revelar` (ação explícita e auditada, `Cache-Control: private, no-store`, `Pragma: no-cache`):
     - Corpo estrito: `{ escopo: 'DOCUMENTOS' | 'INFORMACOES_MEDICAS', finalidade: 'CONFERENCIA_IDENTIFICACAO' | 'VERIFICACAO_DUPLICIDADE' | 'TRIAGEM_CLINICA_SVO' }`.
     - Exige coerência entre escopo e finalidade (`DOCUMENTOS` com `CONFERENCIA_IDENTIFICACAO` ou `VERIFICACAO_DUPLICIDADE`; `INFORMACOES_MEDICAS` exclusivamente com `TRIAGEM_CLINICA_SVO`).
     - Revalida sessão ativa, perfil e associação à unidade SVO dentro da transação com bloqueio `FOR SHARE`.
     - Registra auditoria categorizada sem qualquer dado pessoal (`REVELOU_DOCUMENTOS_EXTERNOS_SVO id=<id> finalidade=<enum>` ou `REVELOU_INFORMACOES_MEDICAS_SVO id=<id> finalidade=<enum>`).
     - Jamais retorna credencial secreta, digest, chave de idempotência ou envelope de recuperação.
     - No frontend, os dados revelados existem apenas na memória do componente e são descartados imediatamente ao ocultar, fechar o painel, trocar de solicitação, alterar conta/sessão ou receber `401`/`403`.

---

## 2. Inventário de Campos Coletados, Finalidade, Visibilidade e Retenção (LGPD)

Princípios aplicados conforme **Lei nº 13.709/2018 (LGPD), arts. 6º, 7º, 11 e 46** (finalidade, adequação, necessidade, transparência e segurança). A ciência do aviso de privacidade no formulário registra transparência ao titular e **não substitui** a base legal institucional aplicável (ex.: execução de políticas públicas / cumprimento de obrigação legal ou regulatória / tutela da saúde pela FSPH).

| Campo | Obrigatoriedade | Titular / Categoria | Finalidade e Necessidade | Listagem / Detalhe Base / Portal Público | Detalhe Externo Padrão | Revelação Auditada (`POST /revelar`) | Retenção (`SCRUM-295`) |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| `tipo_solicitante` | Obrigatório | Classificação (`PESSOA_FISICA` / `INSTITUICAO`) | Distinguir atendimento cidadão vs. institucional | Oculto | Visível | — | Preservado (não identificável isoladamente após expurgo) |
| `nome_instituicao` | Obrigatório se `INSTITUICAO` | Pessoa jurídica / hospital | Identificar a unidade solicitante na triagem | Oculto | Visível | — | Removido (`NULL`) aos 12 meses após encerramento |
| `nome_solicitante` | Obrigatório | Cidadão ou representante (Dado pessoal) | Contato operacional e confirmação do chamado | Oculto (`Solicitação externa`) | Visível sob demanda | — | Removido (`NULL`) aos 12 meses após encerramento |
| `cpf_solicitante` | Obrigatório se `PESSOA_FISICA`; opcional se `INSTITUICAO` (XOR CNPJ) | Cidadão ou representante (Dado pessoal) | Identificação do solicitante/representante na triagem | Oculto | **Mascarado** (`***.xxx.xxx-**`) | Completo (`escopo: DOCUMENTOS`) | Removido (`NULL`) aos 12 meses após encerramento |
| `cnpj_solicitante` | Opcional se `INSTITUICAO` (XOR CPF); proibido se `PESSOA_FISICA` | Instituição (Pessoa jurídica) | Identificação institucional sem exigir CPF do representante | Oculto | **Mascarado** (`**.***.xxx/xxxx-**`) | Completo (`escopo: DOCUMENTOS`) | Removido (`NULL`) aos 12 meses após encerramento |
| `telefone_solicitante` | Obrigatório | Cidadão ou representante (Dado pessoal) | Retorno rápido da triagem/equipe SVO e futura integração `SCRUM-322` | Oculto | Visível sob demanda | — | Removido (`NULL`) aos 12 meses após encerramento |
| `email_solicitante` | Obrigatório | Cidadão ou representante (Dado pessoal) | Canal formal de contato e futura verificação `SCRUM-322` | Oculto | Visível sob demanda | — | Removido (`NULL`) aos 12 meses após encerramento |
| `nome_falecido` | Obrigatório | Falecido (Identificação operacional) | Triagem, prevenção de confusão de atendimento e coleta SVO | Oculto | Visível sob demanda | — | Removido (`NULL`) aos 12 meses após encerramento |
| `documento_falecido` | Opcional | Falecido (Identificação auxiliar) | Auxílio na identificação e detecção de possível duplicidade | Oculto (apenas booleano `possivel_duplicidade` no detalhe base) | **Mascarado** | Completo (`escopo: DOCUMENTOS`) | Removido (`NULL`) aos 12 meses após encerramento |
| `local_ocorrencia`, `numero_imovel`, `sem_numero_imovel`, `complemento_ocorrencia`, `ponto_referencia` | Endereço e número/S/N obrigatórios; complemento/referência opcionais | Localização operacional | Deslocamento e localização exata pela equipe SVO | Apenas `local_ocorrencia` na fila interna; oculto no portal público | Visível sob demanda | — | Descaracterizado (`Endereço removido`) / `NULL` aos 12 meses |
| `latitude_ocorrencia`, `longitude_ocorrencia`, `fora_area_cobertura` | Opcionais (em par) / indicador booleano | Localização geográfica | Auxílio de roteirização e alerta de ocorrência fora de Sergipe | Oculto no portal público | Visível sob demanda | — | Removido (`NULL`) aos 12 meses após encerramento |
| `data_hora_ocorrencia` | Obrigatório | Evento operacional | Priorização e triagem cronológica do SVO | Oculto | Visível sob demanda | — | Removido (`NULL`) aos 12 meses após encerramento |
| `descricao_ocorrencia` | Obrigatório | Relato operacional | Avaliação inicial de pertinência e condições de acesso | Oculto | Visível sob demanda | — | Removido (`NULL`) aos 12 meses após encerramento |
| `informacoes_medicas` | Opcional | **Dado pessoal sensível de saúde (LGPD art. 11)** | Biossegurança da equipe SVO e triagem clínica indispensável | Oculto | **Oculto** (somente `possui_informacoes_medicas`) | Completo (`escopo: INFORMACOES_MEDICAS`, finalidade clínica) | Removido (`NULL`) aos 12 meses após encerramento |
| `ciencia_aviso_privacidade`, `versao_aviso_privacidade` | Obrigatórios | Evidência de transparência | Registro da versão do aviso exibida no envio | Oculto | Versão exibida sob demanda | — | Preservados como metadado não identificável de conformidade |

### Avaliação Institucional Pendente (Governança FSPH)
- **Documento completo na triagem e dados médicos (`informacoes_medicas`):** o sistema implementa mascaramento padrão e revelação segregada com auditoria categorizada; a FSPH deve formalizar em norma interna qual base legal (LGPD arts. 7º e 11) autoriza a coleta e a revelação em produção e se algum campo opcional (como `documento_falecido` ou `informacoes_medicas`) deve ser removido ou restringido adicionalmente.
- **Versionamento do Aviso de Privacidade:** o frontend mantém o padrão configurável `VITE_AVISO_PRIVACIDADE_SVO_VERSAO` (fallback `2026-11-v1` para não quebrar ambientes já configurados com `AVISO_PRIVACIDADE_SVO_VERSOES=2026-11-v1`). Quando a FSPH aprovar nova versão formal do texto (ex.: `2026-12-v2`), basta incluir ambas na transição em `AVISO_PRIVACIDADE_SVO_VERSOES=2026-11-v1,2026-12-v2` no backend antes de atualizar `VITE_AVISO_PRIVACIDADE_SVO_VERSAO=2026-12-v2` no frontend.

---

## 3. Matriz de Acesso por Perfil

| Perfil / Contexto | `POST /externas` (Criar) | `GET /solicitacoes-svo` e `GET /:id` | `GET /:id/detalhes-externos` | `POST /:id/detalhes-externos/revelar` | `POST /externas/correcao` |
| :--- | :---: | :---: | :---: | :---: | :---: |
| Visitante anônimo / Cidadão | Permitido (flag ativa + cotas) | `401` | `401` | `401` | Permitido com protocolo + segredo (somente contato/endereço; **nunca** CPF/CNPJ/tipo/instituição) |
| `ADMINISTRADOR` (ativo) | `403 USAR_FLUXO_INTERNO_SVO` | Permitido (sem PII externo) | Permitido (auditado, mascarado) | Permitido (auditado) | — |
| `GESTOR_SVO` **associado à unidade SVO** | `403 USAR_FLUXO_INTERNO_SVO` | Permitido (sem PII externo) | Permitido (auditado, mascarado) | Permitido (auditado) | — |
| `GESTOR_SVO` **sem associação SVO** | Modo cidadão (`SCRUM-272`) | `403` | `403` | `403` | — |
| `GESTOR_FROTA`, `MOTORISTA_SVO`, `MOTORISTA_FROTA`, `INTEGRANTE_SVO`, `SOLICITANTE` | Modo cidadão (`SCRUM-272`) | `403` | `403` | `403` | — |
| Sessão expirada / revogada (`versao_sessao`) ou inativa | `401` / `403` | `401` / `403` | `401` / `403` | `401` / `403` | — |

---

## 4. Banco de Dados, Privilégios Mínimos e Retenção

- **Migration aditiva:** `src/backend/database/migrations/20261206000000_scrum_411_cnpj_portal_svo.js` (nenhuma migration anterior foi alterada).
- **Coluna:** `solicitacoes_svo_dados_externos.cnpj_solicitante CHAR(14) NULL DEFAULT NULL`. Registros legados permanecem intactos com `cpf_solicitante` preservado e `cnpj_solicitante = NULL`.
- **Constraint `chk_svo_externa_ciclo_pessoal`:**
  - Registro ativo: `PESSOA_FISICA` exige `cpf_solicitante` válido e `cnpj_solicitante IS NULL`; `INSTITUICAO` exige exatamente um entre `cpf_solicitante` válido ou `cnpj_solicitante` válido (`^[0-9A-Z]{12}[0-9]{2}$`, vedadas sequências numéricas repetidas e 12 zeros iniciais).
  - Registro anonimizado ou expurgado: exige `cpf_solicitante IS NULL AND cnpj_solicitante IS NULL` junto aos demais campos removidos.
- **Privilégios mínimos (`privilegiosSolicitacoesExternasSvo.cjs`):** `POSTGRES_APP_USER` recebe `INSERT` em `cnpj_solicitante`, mas **não** recebe `UPDATE` nem `DELETE` — preservando imutabilidade de identificação no banco.
- **Retenção (`SCRUM-295`):** `retencao_fase3.aplicar_base` e `privilegiosRetencaoFase3.cjs` foram atualizados para limpar `cnpj_solicitante = NULL` no expurgo autorizado e conceder `UPDATE (cnpj_solicitante)` exclusivamente à role `fsph_retencao_fase3_definer`.
- **Rollback seguro:** `down()` bloqueia reversão caso existam registros com `cnpj_solicitante IS NOT NULL` (caminho seguro em produção: roll-forward).

---

## 5. Preservação de Entregas Anteriores e Alinhamento com SCRUM-322

- **SCRUM-263 / 264 / 265 / 266 / 268 / 270 / 271 / 272 / 295 / 374:** preservados integralmente (idempotência e prova de tentativa, recuperação de comprovante com payload normalizado incluindo CNPJ, correção externa restrita a contato/endereço sem alterar CPF/CNPJ, conferência manual versionada, correção de local na triagem, recusa com justificativa pública distinta, decisão de cancelamento, cotas/honeypot e retenção auditada).
- **SCRUM-322 (recuperação futura de acesso):** `email_solicitante` e `telefone_solicitante` continuam obrigatórios para ambos os tipos de solicitante (inclusive instituições que informam CNPJ), garantindo compatibilidade com o futuro canal de verificação de titularidade sem depender de CPF.
