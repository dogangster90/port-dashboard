# 항만 혼잡도 대시보드
1. GitHub 저장소에 올리고 Settings > Secrets 에 AISSTREAM_API_KEY (필수), SLACK_WEBHOOK_URL (선택) 등록
2. Actions 탭에서 collect-port-data 를 Run workflow (이후 30분마다 자동 실행, public/data.json 갱신)
3. Vercel/Netlify/Cloudflare Pages 에 연결, 출력 디렉터리 = public (커밋마다 자동 재배포)
로컬 테스트: npm i && AISSTREAM_API_KEY=... node scripts/collect.js && npx serve public
