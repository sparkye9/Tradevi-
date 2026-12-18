/** Display-time guard shared by both GR panels. Does not represent an execution. */
/** @param {Pick<import('./grStrategy').GRSignal,'stage'|'stageAt'|'detectedAt'|'side'|'entry'|'stop'>} signal @param {number|null} spot @param {boolean} fresh @param {number} nowMs @returns {import('./grStrategy').GRStage} */
export function viewGRStage(signal,spot,fresh,nowMs){
  if(signal.stage==='MISSED'||signal.stage==='INVALIDATED')return signal.stage;
  const age=nowMs-Date.parse(signal.stageAt), setupAge=nowMs-Date.parse(signal.detectedAt);
  if(!fresh||!Number.isFinite(age)||age< -5000||!Number.isFinite(setupAge)||setupAge< -5000||spot==null||!Number.isFinite(spot)||spot<=0)return 'MISSED';
  const sign=signal.side==='call'?1:-1,risk=sign*(signal.entry-signal.stop);
  if(!Number.isFinite(risk)||risk<=0)return 'MISSED';
  if(sign*(spot-signal.stop)<=0)return 'INVALIDATED';
  if(signal.stage==='CONFIRMED'&&(age>120000||sign*(spot-signal.entry)>risk*.35||sign*(spot-signal.entry)<0))return 'MISSED';
  if(signal.stage!=='CONFIRMED'&&(setupAge>1800000||sign*(spot-signal.entry)>risk*.75))return 'MISSED';
  return signal.stage;
}
