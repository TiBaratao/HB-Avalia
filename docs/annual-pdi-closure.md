# Fechamento anual do PDI

O líder preenche uma avaliação de PDI por colaborador e por mês. O formulário reutiliza os critérios, pesos e fórmula canônica de `functions/promotion-scoring.js`. Cada envio persiste indicadores, competências, soma dos critérios e responsável. O painel anual mostra os 12 meses e sua cobertura; a média anual é a média simples das notas mensais preenchidas. Avaliações regulares de desempenho não são copiadas para o PDI mensal.

## Regra temporal e cálculo

O período é o ano civil selecionado, de janeiro a dezembro, no fuso `America/Sao_Paulo`. O mês é informado no formulário e o servidor impede datas futuras. Cada colaborador tem um registro único por mês. Os critérios precisam estar completos para salvar. Uma edição cria uma revisão e preserva os valores anteriores. Mês vazio aparece sem nota e integra a cobertura (por exemplo, `8/12`). A média anual dá peso igual a cada mês preenchido; a fórmula canônica arredonda os pontos por critério a quatro casas e a média anual não recebe arredondamento intermediário.

## Acesso, destino e histórico

O servidor deriva a empresa pelo perfil autenticado e valida membership ativo. Líderes podem preencher e consultar somente colaboradores ativos `EMPLOYEE` que compartilham uma equipe atual; o histórico mensal de outra equipe não fica acessível após mudança de equipe. Admins consultam somente fechamentos recebidos na própria empresa/loja. A identidade, o papel, os resultados e o destino não são aceitos do cliente.

Os registros mensais ficam em `companies/{companyId}/monthlyPdi/{employeeId}_{year}_{month}` e as revisões em sua subcoleção `revisions`. Leitura e escrita direta do cliente são negadas nas regras Firestore; rotas autenticadas de servidor aplicam a autorização e o cálculo. Os fechamentos anuais ficam em `companies/{companyId}/annualPdiClosures/{employeeId}_{year}`. O envio anual só é liberado a partir de 1º de janeiro do ano seguinte, no horário de São Paulo. Cada envio cria uma revisão imutável contendo notas e critérios mensais, média anual, cobertura e responsáveis.

O fechamento anual é um registro de acompanhamento; ele não cria, aprova nem altera pedidos de promoção. O fluxo de promoção permanece separado. Dados históricos de avaliações e de promoção não são reescritos.
