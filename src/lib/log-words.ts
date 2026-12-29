/**
 * 로그의 정해진 문구에 나오는 영어 낱말. 여기 없는 영어는 이름이나 값일 수 있어 `mask-log.ts`가 가린다.
 * 사람이나 회사의 이름, 주문 같은 업무 값으로 쓰일 낱말은 넣지 않는다.
 */
const WORDS = `
a able abort about above absent accept access account acquire across action activate active actual add address admin after again against age ago alias all allocate allow
already also alter always ambiguous amount an and annotation another any api app append application apply arg argument array as assign assume async at attempt attribute auth authenticate
authentication author authority authorize auto available await aware aws back backend bad balance bad base batch be bean because been before begin being below between bigint binary bind bit
blank block body boolean boot both bound boundary break broken bucket buffer bug build builder bulk but by byte cache call callback can cancel candidate cannot capacity card cardinality case
cast catch cause certificate chain change channel char character charset check child chunk circular class classpath clause clean clear client clock close cluster code codec collection column
command commit common communication compare compatible compile complete component compute concurrent condition config configuration configure conflict connect connection connector constraint
construct constructor consume contain container content context continue control convert converter copy core correct corrupt could count coupon create credential critical current cursor custom customer
cycle damaged data database datasource date datetime day deadlock debug decimal declare decode default defer define definition delay delete deny denied dependency depend deploy deprecated
descriptor deserialize destination destroy detail detect developer device did differ different digest direct directory disable disconnect disk dispatch display distinct division do document
does domain don done double down download driver drop due duplicate duration during dynamic each early ec ecr ecs edit either element else email empty enable encode encounter encrypt end
endpoint engine enough ensure entity entry enum environment equal error escape evaluate evaluation event every exact exceed except exception exclusive exec execute execution executor exhaust
exist exit expect expire expired explicit export expression extend external extra extract factory fail failure false fatal fault feature fetch field file fill filter final find finish first
fix flag flash float flow flush flyway follow for forbidden force foreign fork form format found fragment frame framework free from full function future gateway generate generator generic get
give global got grant group handle handler handshake hang happen has hash have header heap heartbeat hibernate hikari hold hook host hour http https id identifier identify identity idle if ignore
illegal image immediate implement implementation implicit import in inactive include incompatible incomplete inconsistent incorrect increase index info inherit init initial initialize initiate
inject injection inner input insert inside instance instantiate instead insufficient int integer integrity interface intercept interceptor internal interrupt interval into invalid invocation
invoke io ioexception ip is isn isolation issue it item iterator its jar java jackson jdbc jdk job join jpa json jvm keep kernel key kill kind known kms lack lambda large last late latest launch
launcher layer lazy lead leak least leave left length less let level libc library lifecycle like limit line link list listen listener little load loader local localhost locate location lock log
logger login long lookup loop lost low main maintenance make malformed manage management manager mandatory manual map mapper mapping mark match max maximum may mean member memory merge message meta
metadata metaspace method metric migrate migration millis millisecond min minimum minute mismatch miss missing mode model module monitor month more most move ms much multiple must mutable my
name native negative nest nested net network never new next no node non none not nothing notice notification now null number numeric object of off offline offset ok old on once one online only
open operand operation operator option optional or oracle order organization origin other out outer output outside over overflow overlap override own owner package pagination page pair param
parameter parent parse parser part partial participate partition pass password patch path pattern pause payload payment peer pending per perform performance period permission permit persist
persistence phase phone physical ping placeholder plain plan platform please plugin point policy pool pooled port position positive possible post postgres postgresql precision prefix prepare
prepared present prevent previous primary principal print prior private privilege problem procedure proceed process processor produce profile program progress project propagate property protect
protocol provide provider proxy public publish pull push put query queue quote quota raise range rate rather raw reach read reader ready real reason receive recent recognize record recover
recovery recursive redirect redis reduce refer reference reflect refresh refund refuse region register registry reject relate relation release reload remain remote remove rename render repeat
replace replica reply report repository request require reserve reset resolve resolver resource respond response rest restart restore restrict result resume retrieve retry return revoke right
role roll rollback root route row rule run runner runtime safe same sample save savepoint scan schedule scheduler schema scope script search second secret section secure security see select self
semaphore send separate sequence serial serialize serializer server service servlet session set setter setting several shared should shut shutdown sign signal signature simple since single size
skip sleep slow small smallint snapshot so socket software some source space spec specific specify split spring sql ssl stack stage stale start startup state statement static status step still
stop storage store stream string strict strategy style sub submit subquery succeed success successful such suffix suppress suspend support sure switch synchronize syntax system table tag target
task tasklet tcp template temporary term terminate test text than that the their them then there these they this those though thread three throw throwable time timeout timer timestamp tls to
together token too tool top topic total trace track trail transaction transfer transient transmit transport tree tried trigger trim true truncate trust try tuple two type unable unauthorized
unavailable unaware unbound uncaught uncheck unchecked undefined under undo unexpected unhandled unique unit unknown unless unlock unmap unprocessable unreachable unrecognized unresolved
unsupported until up update upgrade upload upstream url use user username using usage utc utf valid validate validation validator value varchar variable vary varying verify version very via
view violate violation virtual visible wait want warn warning was wasn watch way we web week were what when where whether which while who whole why will window with within without won work worker
would wrap write writer wrong xml year yet you your zero zone
abstract authorization bearer cookie sent lost thrown taken made idx uk pk fk seq cnt memo ddl arn occur involve grammar satisfy unsatisfied express through qualify inline entitymanager readable nullable writable reachable
arraycopy asc avg cascade clob coalesce cross desc exists full having inner intersect limit nvl returning rownum union values sum
apache baomidou batik catalina checkpoint cglib ddl dml dns dto ec2 eof gc glue groovy gzip iam ibatis jakarta javax jre jwt kafka lettuce lombok mariadb mybatis mvc mysql netty nginx nio okhttp
orm oom pid pom rds restclient resttemplate s3 sdk sns sqs ssm sts tomcat tz uri uuid vo vpc webclient yaml yml
bytecode cleanup completion conditional consumer converted cron deadline deserialization dispatcher healthy hint illegalstate initialization isolated keyspace lease lookup outofmemory
overhead producer readonly reconnect resolution resubmit scheduled serialization slot stdout stderr stopping subject throttle throttling timed tokens tolerance unmarshal unexpectedly wrapper written
`;
const known = new Set(WORDS.split(/\s+/).filter(Boolean));

/** 정해진 문구에 쓰는 낱말인지. 끝이 바뀐 꼴(-s, -ed, -ing, -ly 등)도 본다. */
export function isLogWord(word: string) {
  const lower = word.toLowerCase();
  if (lower.length <= 1 || known.has(lower)) return true;
  for (const end of ["s", "es", "d", "ed", "ing", "ly", "er", "ies", "ied", "n", "n't", "able", "ment"]) {
    if (!lower.endsWith(end)) continue;
    const stem = lower.slice(0, -end.length);
    // stopped → stop, mapping → map, timing → time, retries → retry
    if (known.has(stem) || known.has(`${stem}e`) || known.has(`${stem}y`)) return true;
    if (/(.)\1$/.test(stem) && known.has(stem.slice(0, -1))) return true;
  }
  return false;
}
