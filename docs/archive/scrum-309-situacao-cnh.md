# SCRUM-309: situação da CNH e motivos de impedimento

O sistema passa a dizer, em todas as telas e pela mesma regra, se a CNH de cada motorista está **válida**, **a vencer**, **vencida** ou com **cadastro incompleto**. Quando um motorista não pode ser escalado, o gestor autorizado vê o motivo.

Dependências: SCRUM-308 e SCRUM-166 (contrato), {a11y} e SCRUM-296 (integração), SCRUM-297 (homologação). Novos bloqueios, avisos e categorias só serão ativados depois da aprovação registrada em SCRUM-298.

## Fonte de verdade

O cálculo é feito só no backend, em `src/backend/src/constants/situacaoCnh.ts`, sempre no **dia civil de Brasília** (`hojeCivil`, America/Sao_Paulo). O frontend apenas exibe o campo `situacao_cnh` e nunca usa o relógio do navegador.

```ts
situacao_cnh: {
  situacao: 'VALIDA' | 'A_VENCER' | 'VENCIDA' | 'INCOMPLETA';
  impedido_por_validade: boolean;     // barreira de agendamento na data de referência, separada da situação cadastral
  validade: 'AAAA-MM-DD' | null;        // null: data ilegível
  dias_para_vencimento: number | null;  // 0 = vence hoje; negativo = vencida
  pendencias: ('NUMERO' | 'CATEGORIA' | 'VALIDADE')[];
  referencia: 'AAAA-MM-DD';             // dia civil (Brasília) usado no cálculo
  fonte: 'CADASTRO';
  conferencia: 'NAO_REALIZADA';
}
```

Precedência (`indicarCnh`):
1. **INCOMPLETA** quando a validade é ilegível ou está fora dos limites do cadastro (2000-01-01 a 2099-12-31). Nesse caso nenhum vencimento é inferido. É o mesmo critério da "revisão cadastral" (`REVISAO_CADASTRAL`) que a SCRUM-308 aplica em `/documentos/vencimentos` e em `cnhVencida`.
2. **VENCIDA** quando a validade é anterior a hoje.
3. **INCOMPLETA** quando há outra pendência cadastral: número sem 11 dígitos ou com todos iguais, ou categoria fora da lista aprovada.
4. **A_VENCER** quando faltam até 30 dias, inclusive; acima disso, **VALIDA**.

O bloqueio das operações não muda: continua comparando a data gravada. Uma validade legada anterior a 2000 aparece como "Cadastro incompleto (revise validade)" e o agendamento é recusado com a mensagem de CNH vencida no período.

### Conceitos separados

| Conceito | Onde fica | Observação |
|---|---|---|
| Indicação cadastral | `situacao_cnh` | Compara a data cadastrada com hoje. Não é condição oficial. |
| Conferência | `conferencia: 'NAO_REALIZADA'` | Não há fonte legítima integrada (órgão de trânsito ou RENACH). Suspensão e cassação **não** são conhecidas. A conferência **manual** da SCRUM-310 fica em `conferencia_cnh` e não altera este campo, que continua indicando a ausência de conferência oficial. |
| Tipo de motorista | `tipo_motorista` | FROTA ou SVO. Sem mudança. |
| Disponibilidade | `status` + conflitos de agenda | Sem mudança. |
| Elegibilidade para veículo ou viagem | serviço da transação | Hoje depende só da validade cobrir o período. Categoria por veículo continua pendente. |

## Contrato de validade (inalterado)

A CNH vale **até o fim do dia da validade, inclusive**. Para ser escalado, o motorista precisa de `validade_cnh >= último dia civil (Brasília) do período previsto` (`cnhCobreAte`).

| Operação | Serviço | Dia conferido | Lock |
|---|---|---|---|
| Disponibilidade (ADM) | `disponibilidadeService.consultar` | último dia da solicitação (chegada ou saída) | leitura |
| Agendamento ADM | `criarViagemFrota` → `garantirCnhValida` | último dia da solicitação | `FOR UPDATE` no motorista |
| Reprogramação ADM | `reprogramarAdministrativa` | último dia do novo período | `FOR UPDATE` no motorista |
| Alocação e reprogramação SVO | `alocarOrdemSvo` | dia do `fim_previsto` | `FOR UPDATE` no motorista e lock da agenda |
| Liberação na fila SVO | `reavaliarFilaSvo` | **hoje** | `FOR UPDATE` no motorista e lock da agenda |

Uma viagem que passa da meia-noite em Brasília exige validade no dia seguinte. Um fim às 23:59 em Brasília (02:59Z do dia seguinte) conta como o próprio dia.

A edição da CNH (SCRUM-308) também usa `FOR UPDATE` no motorista. Com isso, agendamento, alocação e reprogramação esperam a edição concorrente e veem a validade nova (teste PostgreSQL abaixo).

Viagens concluídas não são reavaliadas: mudar a CNH depois não altera o histórico.

A recusa agora explica o motivo, sem mudar o critério:

```json
400 { "erro": "A CNH do motorista vale até 09/03/2098, antes do fim previsto (10/03/2098).",
      "codigo": "CNH_VENCIDA_NO_PERIODO",
      "contexto": { "validade_cnh": "2098-03-09", "ultimo_dia": "2098-03-10" } }
```

## Onde aparece

| Ponto | Mudança |
|---|---|
| `GET /motoristas`, `GET /motoristas/:id`, `POST/PATCH /motoristas` | Incluem `situacao_cnh`. `GET /motoristas/me` segue devolvendo só a identificação (SCRUM-308). A lista continua sem o número: a checagem estrutural é feita no SQL (`sqlNumeroCnhEstrutural`) e não sai na resposta. |
| `GET /dashboard` | `alertas` ganha `motoristas_cnh_a_vencer`, `motoristas_cnh_incompleta`, `dias_aviso_cnh` e `referencia_cnh`. O `total` segue contando só os impedimentos (manutenção + CNH vencida). |
| `GET /documentos/vencimentos` | Usa o dia de Brasília no lugar de `CURRENT_DATE`, que dependia do fuso da sessão do banco, no cálculo dos dias e na ordenação. A janela de 30 dias é a mesma constante (`DIAS_AVISO_CNH`). A `REVISAO_CADASTRAL` da SCRUM-308 foi mantida. |
| `GET /solicitacoes-viagem/:id/disponibilidade` | Inclui `ultimo_dia` e `motoristas_impedidos: [{ id, nome, motivo, mensagem }]`: motoristas FROTA livres no período que ficaram de fora só pela CNH. A rota continua restrita a ADM e GF. A lista de disponíveis não muda. |
| Tela de motoristas | Selo com ícone e texto por situação ("Válida", "Vence hoje", "Vence em N dias", "Vencida", "Cadastro incompleto", "Situação indisponível"), detalhe para leitor de tela e aviso da fonte. O cartão "CNH Vencida" mostra também a vencer e incompletas. |
| Início (dashboard) | O bloco de CNH mostra a vencer e incompletas como informação. |
| Multas (RN15) | O alerta separa vencidos de a vencer e destaca as CNHs. O aviso de revisão cadastral da SCRUM-308 continua separado. |
| Nova Viagem e Agendar Coleta SVO | Motorista com CNH vencida aparece como "— CNH vencida", desabilitado e nunca pré-selecionado. Na reprogramação SVO, o motorista atual continua selecionável para o gestor ver o motivo. |
| Análise da solicitação | Lista "Motoristas impedidos pela CNH" com a mensagem do backend. |

O `Badge` (SCRUM-307) usa uma forma de ícone por tom e cores por token. Por isso os estados continuam distinguíveis no tema claro, no escuro, em alto contraste e nas paletas de daltonismo.

## Divergências encontradas e como foram alinhadas

| Divergência | Tratamento |
|---|---|
| A tela de motoristas comparava a validade com a data em UTC (em `develop`), então entre 21h e 0h de Brasília já mostrava "vencida" a CNH do dia. | A SCRUM-308 trocou para o dia de Brasília; agora a tela usa só o `situacao_cnh` do backend. |
| `/documentos/vencimentos` calculava os dias com `CURRENT_DATE`, que segue o fuso da sessão do banco. | Passou a receber o dia de Brasília calculado no backend. |
| A fila SVO convertia a validade com `toISOString()`. Num processo com fuso positivo, o `Date` do driver (meia-noite local) recuava um dia. | `dataCivilDoBanco` usa os componentes locais. Não muda nada com o fuso de Brasília ou UTC. |
| A liberação da fila SVO confere **hoje**, enquanto a alocação confere o **fim previsto**. | **Mantido.** O fim previsto já foi conferido na alocação ou reprogramação, e uma edição posterior da CNH com data entre hoje e o fim previsto só seria barrada por um bloqueio novo. Fica pendente (abaixo). |

Na criação administrativa, o formulário lê disponíveis e impedidos na resposta de disponibilidade da solicitação. O backend classifica os motoristas a partir de uma única consulta. A programação SVO e a reprogramação administrativa consultam `/motoristas` com o tipo de motorista e o `fim_previsto` em ISO 8601. O campo contextual `impedimento_cnh_no_periodo` contém a mensagem do servidor ou `null` quando a CNH cobre o último dia civil em Brasília. A escrita continua revalidando sob lock.

## Políticas pendentes (documentadas e desativadas)

Nenhuma delas tem efeito no sistema até a aprovação da liderança e do setor competente, registrada em SCRUM-298:

1. **Intervalos de aviso**: 90, 60, 30, 15 e 7 dias (`INTERVALOS_AVISO_CNH_PENDENTES`) ficam só como opções. O sistema mantém a janela única de 30 dias do aviso atual (RN15). Notificações de vencimento não foram criadas.
2. **Categoria por veículo**: não há matriz de categoria exigida por tipo ou capacidade de veículo. A categoria cadastrada não bloqueia operação.
3. **Suspensão e cassação**: dependem de fonte legítima, que não está integrada. O sistema não infere nenhuma delas.
4. **Cadastro incompleto**: é sinalizado, mas não bloqueia.
5. **Liberação SVO pelo fim previsto**: a liberação continua conferindo o dia de hoje.
6. **Edição da CNH com viagens já agendadas**: reduzir a validade não reavalia viagens AGENDADAS. A liberação SVO confere o dia de hoje, e o início da viagem administrativa não reconfere a CNH.
7. **CTB, arts. 143 e 162**: o art. 143 trata das categorias de habilitação. O art. 162 lista as infrações por dirigir sem habilitação, em categoria diferente ou com a CNH vencida (o inciso V cita validade vencida há mais de 30 dias). O sistema é mais restritivo: bloqueia a partir do dia seguinte à validade e não adota a tolerância de 30 dias. A leitura vigente desses artigos e a política resultante **precisam ser verificadas pelo setor competente antes do aceite**. Este documento não substitui essa verificação.

## Evidências desta entrega

Ambiente: Windows 10, Node local e PostgreSQL 15 descartável em container (`frotas_teste`, porta 55433, role de aplicação criada por `database/init/01-criar-usuario-app.sh`, 37 migrations e seeds). Todos os dados são sintéticos (`@testes.invalid`, CNH geradas).

| Cenário | Resultado |
|---|---|
| `situacaoCnh.test.ts`, com relógio fixo: virada 23:59:59 → 00:00 em Brasília, virada de ano, dia da validade, data anterior e futura, fim previsto que atravessa a meia-noite, janela de 30 dias, incompletos, validade legada fora dos limites, precedência, vencimentos e lista com `setSystemTime` | ✅ 19/19 |
| `situacaoCnhPostgres.test.ts` (`SITUACAO_CNH_POSTGRES_TESTS=1`), com a role de aplicação: ADM disponibilidade, agendamento e reprogramação; fim previsto após a meia-noite; SVO alocação e liberação na fila; edição concorrente da CNH sob lock; viagem concluída intacta; lista, dashboard e vencimentos concordando, incluindo a revisão cadastral | ✅ 7/7 |
| `motoristaCnhPostgres.test.ts` (SCRUM-308, versão de `develop`), no mesmo banco e com a role de aplicação | ✅ 26/26 |
| `reprogramacaoAdministrativaPostgres.test.ts` (regressão) | ✅ 8/8 |
| Suíte completa do backend sem banco, após o merge de `develop` | ✅ 95 arquivos, 2296 testes |
| Frontend: `situacaoCnh.test.ts` e `situacaoCnhTelas.test.tsx` (lista, Nova Viagem, análise, Multas) | ✅ 9 testes |
| Suíte completa do frontend, após o merge de `develop` | ✅ 998; ❌ 2 em `relatoriosApi.test.ts`, que já falham em `develop` (jsdom); `SessaoPush.test.tsx` é instável (26/26 isolado) |
| `npm run build` do frontend | ✅ |

**Não executados ou com ressalva:**
- Rodadas em paralelo no mesmo banco, `reprogramacaoAdministrativaPostgres` e `situacaoCnhPostgres` interferem uma na outra. Em sequência, as duas passam.
- `agendaSvoPostgres` e `chegadaColetaSvoPostgres` exigem um container com porta interna 55432 e IP fixo, e não rodaram. A alocação e a liberação SVO estão cobertas em `situacaoCnhPostgres`.
- Validação visual no navegador em tema escuro e nas paletas inclusivas: não feita nesta sessão. Os estados usam o `Badge` da SCRUM-307, já coberto por esses modos.
- Capturas de tela dos motivos e estados, sem dados pessoais: pendentes.
- SHA, PR e CI: registrar no PR para `develop`.
