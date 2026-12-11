import type { EvaluationCase, Run } from './evaluations'

export function worstDashboardData(run:Run,cases:EvaluationCase[]):{run:Run;cases:EvaluationCase[]} {
  const long='international-account-security-and-refund-escalation-with-multiple-policy-conditions'
  const stressCases=cases.map((item,index)=>index===0?{
    ...item,
    name:`case-${long}`,
    category:long,
    input:`${item.input} ${'Please clarify the purchase date, account owner, support priority, and relevant policy details. '.repeat(18)}`.slice(0,4000),
    expected_output:`${item.expected_output} ${'Use only the documented policy, state the applicable condition, and ask one direct clarification when needed. '.repeat(18)}`.slice(0,4000),
    actual_output:`${item.actual_output??''} ${'The response should explain the policy scope, avoid unsupported promises, and identify what information is still missing. '.repeat(24)}`.slice(0,8000),
    reason:`${item.reason??''} ${'The judge checked the stated deadline, policy scope, relevance to the request, and whether the answer invented a procedure. '.repeat(8)}`,
  }:item)
  return {
    run:{...run,id:`${run.id}-development-stress-long-run-identifier`,generator:{...run.generator,model:'deepseek-enterprise-regional-customer-support-model-with-long-deployment-label'},judge:{...run.judge,deployment:'foundry-gpt-4-1-mini-evaluation-deployment-in-west-europe-region'},dataset:{...run.dataset,file:'golden_dataset_v2_customer-support-policies-international-localization.json'},summary:{...run.summary,total:cases.length,passed:Math.max(0,cases.length-1),failed:0,errors:1,category_performance:[...(run.summary.category_performance??[]),{category:long,total:1,passed:0,coverage:0,success_rate:null}]}},
    cases:stressCases,
  }
}
