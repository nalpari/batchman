import { getAllowedUser } from "@/lib/auth";
import { aiSettings, analyzeProgress, recheckAi, saveAi } from "@/lib/analyze";
import { cancelSso, disconnect, forgetKey, leftKey, loginWithKey, ssoProgress, startSso } from "@/lib/aws-login";
import { collectProgress, startCollect, startRedo } from "@/lib/collect";
import { isLocalRequest } from "@/lib/local";
import { checkRepo, connectRepo, disconnectRepo, setReadsCode } from "@/lib/repo";

/** 브라우저는 POST에 언제나 Origin을 붙인다. 포트가 다른 같은 PC의 사이트도 막는다. */
function isFromThisSite({ headers, url }: Request) {
  return headers.get("origin") === `${new URL(url).protocol}//${headers.get("host")}`;
}

/**
 * AWS 로그인, 수집, 저장소 연결, 분석 다시 받기, AI 고르기는 모두 여기로만 들어온다.
 * 서버 액션으로 만들지 않는다. `next dev`가 서버 액션의 인자를 터미널에 찍어 비밀 키나 토큰이 남는다.
 */
export async function POST(request: Request) {
  if (!isFromThisSite(request) || !(await isLocalRequest()) || !(await getAllowedUser())) {
    return new Response(null, { status: 403 });
  }
  const body = await request.json().catch(() => null);
  switch (body?.action) {
    case "sso":
      return Response.json(await startSso(body.env, body.profile, body.other === true));
    case "progress":
      return Response.json(ssoProgress());
    case "cancel":
      return Response.json(cancelSso());
    case "key":
      return Response.json(await loginWithKey(body.accessKeyId, body.secretAccessKey, body.env));
    case "disconnect":
      return Response.json(await disconnect(body));
    case "left":
      return Response.json(await leftKey(body.env));
    case "forget":
      return Response.json(await forgetKey(body));
    case "collect":
      return Response.json(await startCollect(body.auto === true, body.login));
    case "collected":
      return Response.json(collectProgress(body.job));
    case "repo":
      return Response.json(await connectRepo(body.kind, body.address, body.token, body.id));
    case "repo-off":
      return Response.json(await disconnectRepo(body.id));
    case "repo-check":
      return Response.json(await checkRepo());
    case "repo-code":
      return Response.json(setReadsCode(body.on));
    case "redo":
      return Response.json(await startRedo(body.task, body.env));
    case "analyzed":
      return Response.json(analyzeProgress());
    case "ai":
      return Response.json(aiSettings());
    case "ai-save":
      // 화면은 답을 기다리다 끊고 다음 저장을 보낸다. 늦게 여기까지 온 옛 저장이 새 값을 덮지 않게 한다.
      if (request.signal.aborted) break;
      return Response.json(saveAi(body));
    case "ai-check":
      return Response.json(await recheckAi(body.ai, body.again === true));
  }
  return new Response(null, { status: 400 });
}
