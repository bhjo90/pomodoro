# 뽀모도로

브라우저에서 도는 60분 타이머와 일·주·월 통계다. 주소는 https://bhjo90.github.io/pomodoro/ 이다.

기록은 이 저장소가 아니라 사용자의 Dropbox 앱 폴더에 CSV로 저장된다. 페이지는 그 폴더 하나만 읽고 쓸 수 있다. 로그인 정보는 브라우저에만 남는다. Dropbox 앱이 개발 상태라서 앱을 만든 사람만 연결할 수 있다.

- 빌드 단계가 없는 HTML·CSS·JavaScript다.
- `core.js`는 세션 규칙·CSV·집계, `shared.js`는 공유 폴더 상태, `dropbox.js`는 로그인과 파일 API, `app.js`와 `charts.js`는 화면이다.
- 시험: `node --test test/web.test.mjs`. `test/`의 기록은 지어낸 것이다.
